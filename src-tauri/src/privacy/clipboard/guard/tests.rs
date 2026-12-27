use super::*;
use std::cell::Cell;

const ORIGINAL: Marker = Marker {
    owner: 12,
    format: 42,
    token: [7; 16],
};

struct Board {
    sequence: Cell<u32>,
    change_on_read: Option<u32>,
    marker: Marker,
    attempts: Vec<&'static str>,
    fail: Option<&'static str>,
    busy: bool,
    empties: usize,
}

impl Board {
    fn new() -> Self {
        Self {
            sequence: Cell::new(8),
            change_on_read: None,
            marker: ORIGINAL,
            attempts: Vec::new(),
            fail: None,
            busy: false,
            empties: 0,
        }
    }

    fn open(&mut self) -> Option<Session<'_>> {
        (!self.busy).then_some(Session(self))
    }

    fn publish(&mut self) -> Result<Pending, &'static str> {
        let marker = self.marker;
        Pending::publish(
            &mut Session(self),
            marker,
            ["exclude", "history", "cloud"],
            "text",
        )
    }
}

struct Session<'a>(&'a mut Board);

impl ClipboardSession for Session<'_> {
    type Data = &'static str;

    fn empty(&mut self) -> bool {
        if self.0.fail == Some("empty") {
            return false;
        }
        self.0.empties += 1;
        true
    }

    fn put(&mut self, data: Self::Data) -> bool {
        self.0.attempts.push(data);
        self.0.fail != Some(data)
    }

    fn sequence(&self) -> u32 {
        self.0.sequence.get()
    }

    fn marker_status(&self, marker: &Marker) -> MarkerStatus {
        if let Some(next) = self.0.change_on_read {
            self.0.sequence.set(next);
        }
        if self.0.fail == Some("marker") {
            MarkerStatus::Unavailable
        } else if self.0.marker == *marker {
            MarkerStatus::Original
        } else {
            MarkerStatus::Changed
        }
    }
}

#[test]
fn unicode_is_exactly_nul_terminated_and_embedded_nul_is_not_disclosed() {
    let mut bytes = vec![0xff; text_size("中🔐").unwrap()];
    encode_text("中🔐", &mut bytes);
    assert_eq!(bytes, [0x2d, 0x4e, 0x3d, 0xd8, 0x10, 0xdd, 0, 0]);
    let error = text_size("hidden\0suffix").unwrap_err();
    assert!(!error.contains("hidden") && !error.contains("suffix"));
}

#[test]
fn failures_never_publish_unprotected_text() {
    let order = ["exclude", "history", "cloud", "text"];
    for (index, format) in order.into_iter().enumerate() {
        let mut board = Board::new();
        board.fail = Some(format);
        assert!(board.publish().is_err());
        assert_eq!(board.attempts, order[..=index]);
        assert_eq!(board.empties, 2);
    }
    let mut board = Board::new();
    board.fail = Some("empty");
    assert!(board.publish().is_err());
    assert!(board.attempts.is_empty());
}

#[test]
fn zero_sequence_rolls_back_before_releasing_the_clipboard() {
    let mut board = Board::new();
    board.sequence.set(0);
    assert!(board.publish().is_err());
    assert_eq!(board.empties, 2);
}

#[test]
fn post_close_sequence_is_bound_only_to_the_original_copy() {
    let mut board = Board::new();
    let mut item = board.publish().unwrap();
    board.sequence.set(11);
    board.marker.token = [9; 16];
    assert_eq!(item.confirm_after_close(&Session(&mut board)), Some(false));
    board.marker = ORIGINAL;
    assert_eq!(item.confirm_after_close(&Session(&mut board)), Some(true));
    let expires = item.expires;
    let mut pending = Some(item);
    assert_eq!(LIFETIME, Duration::from_secs(30));
    let start = expires - LIFETIME;
    assert_eq!(
        cleanup(&mut pending, Some(start), || board.open()),
        Some(LIFETIME)
    );
    assert_eq!(cleanup(&mut pending, Some(expires), || board.open()), None);
    assert_eq!(board.empties, 2);
    assert!(pending.is_none());
}

#[test]
fn post_close_retry_binds_only_a_readable_stable_marker() {
    let mut board = Board::new();
    let mut item = board.publish().unwrap();
    board.sequence.set(11);
    let mut attempts = 0;
    let confirmed = retry(
        || {
            attempts += 1;
            assert_eq!(item.sequence.get(), 8);
            board.fail = (attempts == 1).then_some("marker");
            item.confirm_after_close(&Session(&mut board))
        },
        |_| {},
    );
    assert_eq!(confirmed, Some(true));
    assert_eq!(attempts, 2);
    assert_eq!(item.sequence.get(), 11);

    board.change_on_read = Some(12);
    assert_eq!(item.confirm_after_close(&Session(&mut board)), Some(false));
    assert_eq!(item.sequence.get(), 11);
    assert_eq!(board.empties, 1);
}

#[test]
fn marker_read_retry_rechecks_ownership_before_clearing() {
    for replaced in [false, true] {
        let mut board = Board::new();
        let mut pending = Some(board.publish().unwrap());
        let expires = pending.as_ref().unwrap().expires;
        board.fail = Some("marker");
        assert_eq!(
            cleanup(&mut pending, Some(expires), || board.open()),
            Some(RETRY)
        );
        assert_eq!(board.empties, 1);
        assert_eq!(pending.as_ref().unwrap().expires, expires);

        board.fail = None;
        if replaced {
            board.marker.token = [9; 16];
        }
        assert_eq!(
            cleanup(&mut pending, Some(expires + RETRY), || board.open()),
            None
        );
        assert_eq!(board.empties, if replaced { 1 } else { 2 });
        assert!(pending.is_none());
    }
}

#[test]
fn persistent_marker_read_failure_stops_without_clearing() {
    let mut board = Board::new();
    let mut pending = Some(board.publish().unwrap());
    let mut now = pending.as_ref().unwrap().expires;
    board.fail = Some("marker");
    for _ in 0..MAX_RETRIES {
        assert_eq!(
            cleanup(&mut pending, Some(now), || board.open()),
            Some(RETRY)
        );
        assert!(pending.is_some());
        now += RETRY;
    }
    assert_eq!(cleanup(&mut pending, Some(now), || board.open()), None);
    assert!(pending.is_none());
    assert_eq!(board.empties, 1);
}

#[test]
fn changed_sequence_owner_or_marker_never_clears_new_content() {
    for change in 0..5 {
        let mut board = Board::new();
        let mut pending = Some(board.publish().unwrap());
        match change {
            0 => board.sequence.set(9),
            1 => board.sequence.set(0),
            2 => board.marker.owner += 1,
            3 => board.marker.token = [9; 16],
            _ => board.change_on_read = Some(10),
        }
        assert_eq!(cleanup(&mut pending, None, || board.open()), None);
        assert_eq!(board.empties, 1);
        assert!(pending.is_none());
    }
}

#[test]
fn old_timer_observes_the_replacement_deadline() {
    let mut board = Board::new();
    let first = board.publish().unwrap();
    board.marker.token = [3; 16];
    board.sequence.set(12);
    let mut second = board.publish().unwrap();
    second.expires = first.expires + Duration::from_secs(7);
    let mut pending = Some(second);
    assert_eq!(
        cleanup(&mut pending, Some(first.expires), || board.open()),
        Some(Duration::from_secs(7))
    );
    assert_eq!(board.empties, 2);
    assert_eq!(cleanup(&mut pending, None, || board.open()), None);
    assert_eq!(board.empties, 3);
}

#[test]
fn each_busy_retry_rechecks_the_live_clipboard() {
    let mut board = Board::new();
    let mut pending = Some(board.publish().unwrap());
    board.busy = true;
    assert_eq!(cleanup(&mut pending, None, || board.open()), Some(RETRY));
    board.busy = false;
    board.fail = Some("empty");
    assert_eq!(cleanup(&mut pending, None, || board.open()), Some(RETRY));
    board.fail = None;
    board.sequence.set(13);
    assert_eq!(cleanup(&mut pending, None, || board.open()), None);
    assert_eq!(board.empties, 1);
}

#[test]
fn foreground_retry_recovers_and_has_a_finite_budget() {
    let mut attempts = 0;
    let mut elapsed = Duration::ZERO;
    let result = retry(
        || {
            attempts += 1;
            (attempts == 3).then_some(())
        },
        |delay| elapsed += delay,
    );
    assert_eq!(result, Some(()));
    assert_eq!(elapsed, Duration::from_millis(40));
    elapsed = Duration::ZERO;
    assert_eq!(retry(|| None::<()>, |delay| elapsed += delay), None);
    assert_eq!(elapsed, Duration::from_millis(200));
}
