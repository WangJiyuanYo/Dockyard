use super::*;
use crate::privacy::mask::{mask, selection};

fn scope() -> Scope {
    Scope {
        project_id: Some(Uuid::new_v4()),
        environment: "Dev".into(),
    }
}

#[test]
fn adding_a_selection_keeps_the_original_tokens_and_expiry() {
    let sessions = Sessions::default();
    let local = scope();
    let input = "office-42 / 临时地址 / 临时地址";
    let first = sessions
        .put(
            local.clone(),
            mask(input, &[("office-42", "KEY")], false).unwrap(),
            None,
        )
        .unwrap();
    let id = first.session.unwrap();
    let deadline = sessions.state.lock().unwrap().active[&id].expires;
    let hide = || selection(&first.text, "临时地址").unwrap();
    assert!(sessions.put(scope(), hide(), Some(id)).is_err());
    let second = sessions.put(local.clone(), hide(), Some(id)).unwrap();
    assert_eq!(second.session, Some(id));
    assert_eq!((second.hits, second.distinct), (3, 2));
    assert!(!second.text.contains("临时地址"));
    assert_eq!(
        sessions.restore(&local, id, &second.text).unwrap().as_str(),
        input
    );
    let mut state = sessions.state.lock().unwrap();
    let item = state.active.get_mut(&id).unwrap();
    assert_eq!(item.expires, deadline);
    item.expires = Instant::now() - Duration::from_secs(1);
    drop(state);
    assert!(sessions.inspect(&local, id, &second.text).is_err());
    assert!(sessions.put(local, hide(), Some(id)).is_err());
    assert!(sessions.state.lock().unwrap().active.is_empty());
}

#[test]
fn clearing_an_empty_store_invalidates_in_flight_masks() {
    let sessions = Sessions::default();
    let local = scope();
    let generation = sessions.generation().unwrap();
    let pending = selection("one", "one").unwrap();
    sessions.clear();
    assert!(matches!(
        sessions.put_if_current(generation, local.clone(), pending, None),
        Err(error) if error == EXPIRED
    ));
    assert!(sessions.state.lock().unwrap().active.is_empty());
    let fresh = sessions
        .put(local, selection("two", "two").unwrap(), None)
        .unwrap();
    assert!(fresh.session.is_some());
}

#[test]
fn manual_selection_cannot_rewrite_a_placeholder_or_empty_content() {
    let masked = selection("仓库地址", "仓库地址").unwrap();
    for value in ["", " ", "不存在", "PRIVATE", &masked.text] {
        assert!(selection(&masked.text, value).is_err());
    }
}

#[test]
fn restore_checks_final_bytes_after_expansion_and_contraction() {
    let sessions = Sessions::default();
    let local = scope();
    let long = "长".repeat(32);
    let original = format!("{long}/短");
    let masked = mask(&original, &[(&long, "PRIVATE"), ("短", "PRIVATE")], false).unwrap();
    let preview = sessions.put(local.clone(), masked, None).unwrap();
    let id = preview.session.unwrap();
    let padding = ".".repeat(LIMIT - original.len());
    let mut text = format!("{}{padding}", preview.text);
    assert_eq!(sessions.inspect(&local, id, &text).unwrap(), 2);
    assert_eq!(
        sessions.restore(&local, id, &text).unwrap().as_str(),
        format!("{original}{padding}")
    );
    text.push('!');
    assert!(text.len() <= LIMIT);
    assert!(sessions.inspect(&local, id, &text).is_err());
    assert!(sessions.restore(&local, id, &text).is_err());
}

#[test]
fn restore_rejects_expansion_before_approval_or_copy() {
    let sessions = Sessions::default();
    let local = scope();
    let value = "x".repeat(65536);
    let preview = sessions
        .put(local.clone(), selection(&value, &value).unwrap(), None)
        .unwrap();
    let id = preview.session.unwrap();
    assert_eq!(
        sessions
            .inspect(&local, id, &preview.text.repeat(16))
            .unwrap(),
        16
    );
    for invalid in [preview.text.repeat(17), "x".repeat(LIMIT + 1), "\0".into()] {
        assert!(sessions.inspect(&local, id, &invalid).is_err());
        assert!(sessions.restore(&local, id, &invalid).is_err());
    }
}

#[test]
fn substituted_content_is_never_processed_as_a_second_token() {
    let sessions = Sessions::default();
    let local = scope();
    let mut result = selection("one", "one").unwrap();
    let token = result.text.clone();
    result.replacements[0].1 = Zeroizing::new(token.repeat(2));
    let id = sessions
        .put(local.clone(), result, None)
        .unwrap()
        .session
        .unwrap();
    assert_eq!(
        sessions.restore(&local, id, &token).unwrap().as_str(),
        token.repeat(2)
    );
}

#[test]
fn additional_previews_have_a_bound_and_clear_releases_all_sessions() {
    let sessions = Sessions::default();
    let local = scope();
    let add = || sessions.put(local.clone(), selection("one", "one").unwrap(), None);
    for _ in 0..MAX_SESSIONS {
        add().unwrap();
    }
    assert!(add().is_err());
    sessions.clear();
    assert!(add().is_ok());
}
