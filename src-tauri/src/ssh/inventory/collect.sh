exec 2>/dev/null
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin
LC_ALL=C
export PATH LC_ALL

warn() {
    printf 'W\t%s\n' "$1"
}

bounded() {
    seconds=$1
    shift
    if command -v timeout >/dev/null; then
        timeout -k 1 "$seconds" "$@"
    else
        "$@"
    fi
}

proc_link() {
    link=$(readlink -n "$1" && printf .) || return 1
    link=${link%.}
    case $link in *[[:cntrl:]]*) return 1 ;; esac
    case $link in /*) [ "${#link}" -le 4096 ] && printf '%s' "$link" ;; *) return 1 ;; esac
}

java_target() {
    od -A n -v -t u1 -N 131072 "$1/cmdline" | awk '
        function argument(arg) {
            if (++argc == 1) return
            if (skip) { skip = 0; return }
            if (jar) {
                if (arg != "" && arg !~ /^[-@]|[[:cntrl:]]|:\/\// && length(arg) <= 4096)
                    printf "J%s", arg
                exit
            }
            if (!module) {
                if (arg == "-jar") { jar = 1; return }
                if (arg == "-m" || arg == "--module") { module = 1; return }
                if (arg ~ /^(-cp|-classpath|-p|--(class-path|module-path|upgrade-module-path|add-modules|limit-modules|add-reads|add-exports|add-opens|patch-module|enable-native-access|source))$/) {
                    skip = 1
                    return
                }
                if (arg ~ /^--module=/) sub(/^--module=/, "", arg)
                else if (arg ~ /^(-D|-X|-XX:|-agentlib:|-agentpath:|-javaagent:|-verbose|-splash:|--[a-z-]+=)/) return
                else if (arg ~ /^(-(server|client|ea|da|esa|dsa|enableassertions|disableassertions|enablesystemassertions|disablesystemassertions)|--enable-preview|--show-version|-showversion)$/) return
            }
            if (length(arg) <= 1024 && arg ~ /^[A-Za-z_$\200-\377][A-Za-z0-9_.$\200-\377]*(\/[A-Za-z_$\200-\377][A-Za-z0-9_.$\200-\377]*)?$/)
                printf "M%s", arg
            exit
        }
        {
            for (pos = 1; pos <= NF; pos++) {
                if ($pos == 0) {
                    argument(token)
                    token = ""
                } else if (length(token) <= 4096) token = token sprintf("%c", $pos)
            }
        }'
}

ss_listeners() {
    { bounded 4 ss -H -ltnp && printf 'DONE\n'; } | head -c 8388608 | awk -v ids="$*" '
        BEGIN {
            count = split(ids, list, " ")
            for (idx = 1; idx <= count; idx++) wanted[list[idx]] = 1
        }
        $0 == "DONE" { done = 1; next }
        $1 != "LISTEN" || $4 !~ /:[0-9]+$/ { exit 1 }
        {
            port = $4
            sub(/^.*:/, "", port)
            if (port < 1 || port + 0 > 65535) exit 1
            while (match($0, /",pid=[0-9]+,fd=[0-9]+\)/)) {
                pid = substr($0, RSTART + 6, RLENGTH - 6) + 0
                $0 = substr($0, RSTART + RLENGTH)
                if (pid in wanted && !seen[pid, port]++) {
                    if (++ports[pid] > 256) exit 1
                    print pid, port
                }
            }
        }
        END { if (!done) exit 1 }'
}

proc_listeners() {
    {
        ls -lnq "$1/fd" && printf 'FD_OK\n'
        cat "$1/net/tcp" && { [ ! -e "$1/net/tcp6" ] || cat "$1/net/tcp6"; } && printf 'TCP_OK\n'
    } | head -c 8388608 | awk '
        /^[^>]* -> socket:\[[0-9]+\]$/ {
            sockets[substr($NF, 9, length($NF) - 9)] = 1
        }
        $0 == "FD_OK" { fd = 1 }
        $0 == "TCP_OK" { tcp = 1 }
        fd && $4 == "0A" && ($10 in sockets) {
            hex = $2
            sub(/^.*:/, "", hex)
            if (length(hex) != 4 || hex !~ /^[[:xdigit:]]+$/) exit 1
            port = 0
            for (idx = 1; idx <= 4; idx++)
                port = port * 16 + index("0123456789ABCDEF", toupper(substr(hex, idx, 1))) - 1
            if (port && !seen[port]++) {
                if (++count > 256) exit 1
                printf "%s%d", (count == 1 ? "" : ","), port
            }
        }
        END { if (!fd || !tcp) exit 1 }'
}

java_process() {
    dir=/proc/$1
    if ! IFS= read -r comm < "$dir/comm" || [ "$comm" != java ]; then
        warn java_details
        return
    fi
    exe=$(proc_link "$dir/exe") || warn java_details
    case $exe in */java|*/'java (deleted)'|'') ;; *) return ;; esac
    cwd=$(proc_link "$dir/cwd") || warn java_details
    name=
    path=
    if [ -r "$dir/cmdline" ]; then
        target=$(java_target "$dir")
        case $target in
            J*)
                path=${target#J}
                name=${path##*/}
                case $path in
                    /*) ;;
                    *) if [ -n "$cwd" ]; then path=${cwd%/}/${path#./}; else path=; fi ;;
                esac
                if [ "${#path}" -gt 4096 ] || [ "${#name}" -gt 1024 ] || [ -z "$name" ]; then
                    name=
                    path=
                    warn java_target
                fi ;;
            M*) name=${target#M} ;;
            *) warn java_target ;;
        esac
    else
        warn java_details
    fi

    ports=$(printf '%s\n' "$listeners" | awk -v pid="$1" '
        $1 == pid { printf "%s%s", (found++ ? "," : ""), $2 }')
    if [ -z "$ports" ]; then
        ports=$(proc_listeners "$dir") || { ports=; warn java_ports; }
    fi
    if ! IFS= read -r comm < "$dir/comm" || [ "$comm" != java ]; then
        warn java_details
        return
    fi
    printf 'J\t%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$name" "$path" "$cwd" "$exe" "$ports"
}

scan_java() {
    if [ ! -r /proc/self/comm ] || [ ! -r /proc ] || [ ! -x /proc ]; then
        warn proc_missing
        return
    fi
    if awk '$2 == "/proc" && $4 ~ /(^|,)hidepid=(1|2|4|noaccess|invisible|ptraceable)(,|$)/ { hidden = 1 } END { exit !hidden }' /proc/mounts; then
        warn proc_hidden
    fi
    set --
    scanned=0
    for dir in /proc/[0-9]*; do
        scanned=$((scanned + 1))
        if [ "$scanned" -gt 65536 ]; then warn limit; break; fi
        if ! IFS= read -r comm < "$dir/comm"; then
            if [ -d "$dir" ]; then warn proc_hidden; fi
            continue
        fi
        [ "$comm" = java ] || continue
        if [ "$#" -ge 512 ]; then warn limit; break; fi
        set -- "$@" "${dir##*/}"
    done
    [ "$#" -gt 0 ] || return 0
    if ! command -v readlink >/dev/null || ! command -v od >/dev/null; then warn java_tools; fi
    listeners=$(ss_listeners "$@") || { listeners=; warn ss_missing; }
    for pid do
        java_process "$pid"
    done
}

docker_local() {
    duration=$1
    shift
    bounded "$duration" env -i PATH="$PATH" LC_ALL=C DOCKER_CONFIG=/proc/self \
        docker --host "unix://$socket" "$@"
}

scan_docker() {
    if ! command -v docker >/dev/null; then warn docker_missing; return; fi
    socket=
    denied=
    for candidate in /var/run/docker.sock /run/docker.sock "/run/user/$(id -u)/docker.sock"; do
        [ -S "$candidate" ] || continue
        if [ -w "$candidate" ]; then socket=$candidate; break; fi
        denied=1
    done
    if [ -z "$socket" ]; then
        if [ -n "$denied" ]; then warn docker_permission; else warn docker_socket; fi
        return
    fi
    { docker_local 3 version --format '{{json .Server.Version}}' && printf 'DONE\n'; } |
        head -c 256 | awk '
            NR == 1 && length <= 130 && /^"[0-9][a-zA-Z0-9.+_~-]*"$/ { version = $0 }
            END {
                if (NR == 2 && $0 == "DONE" && version != "") print "V\t" version
                else print "W\tdocker_version"
            }' || warn docker_version
    format='[{{json .ID}},{{json .Names}},{{json .Image}},{{json .State}},{{json .Status}},{{json .Ports}},{{json .Networks}},{{json (.Label "com.docker.compose.project")}},{{json (.Label "com.docker.compose.service")}}]'
    { if docker_local 6 ps -a --format "$format"; then printf 'DONE\n'; else printf 'FAILED\n'; fi; } |
        head -c 4194304 | awk '
            { bytes += length + 1 }
            $0 == "DONE" || $0 == "FAILED" { next }
            length > 16382 || substr($0, 1, 1) != "[" { bad = 1; next }
            {
                rest = substr($0, 2)
                row = "["
                for (idx = 1; idx <= 9; idx++) {
                    if (!match(rest, /^"([^"\\[:cntrl:]]|\\["\\\/]|\\u[[:xdigit:]][[:xdigit:]][[:xdigit:]][[:xdigit:]])*"/)) {
                        bad = 1
                        next
                    }
                    field = substr(rest, 1, RLENGTH)
                    rest = substr(rest, RLENGTH + 1)
                    sep = idx == 9 ? "]" : ","
                    if (substr(rest, 1, 1) != sep || length(field) > 8194) { bad = 1; next }
                    rest = substr(rest, 2)
                    if (idx == 1 && (length(field) > 66 || field !~ /^"[[:xdigit:]]*"$/)) { bad = 1; next }
                    if (idx >= 8 && (length(field) > 258 || field !~ /^"[A-Za-z0-9_.-]*"$/)) {
                        bad = 1
                        field = "\"\""
                    }
                    row = row field sep
                }
                if (rest != "") { bad = 1; next }
                if (++count <= 4096) rows[count] = row
            }
            END {
                if ($0 != "DONE") {
                    print (bytes >= 4194304 ? "W\tlimit" : "W\tdocker_query")
                    exit
                }
                for (idx = 1; idx <= count && idx <= 4096; idx++) print "D\t" rows[idx]
                if (bad) print "W\tdocker_format"
                if (count > 4096) print "W\tlimit"
            }' || warn docker_query
}

inventory() {
    printf 'DOCKYARD_INVENTORY_V1\n'
    if ! command -v awk >/dev/null || ! command -v head >/dev/null; then
        warn tools
        printf 'END\n'
        return
    fi
    {
        scan_java
        scan_docker
        printf 'END\n'
    } | awk '
        $0 == "END" { done = 1; next }
        /^W\t/ && seen[$0]++ { next }
        length > 16384 || total + length + 1 > 2097000 { limited = 1; next }
        { total += length + 1; print }
        END {
            if (limited) print "W\tlimit"
            if (done) print "END"
            else exit 1
        }'
}

inventory </dev/null
