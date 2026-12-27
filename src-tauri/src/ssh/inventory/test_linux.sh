set -eu
umask 077
source_dir=$(cd "$(dirname "$0")" && pwd -P)
work=$(mktemp -d /tmp/dockyard-inventory.XXXXXXXX)
cd "$work"
[ "$(pwd -P)" = "$work" ] || exit 1
cleanup() {
    for pid in ${jar_pid:-} ${main_pid:-}; do
        kill "$pid" 2>/dev/null || :
        wait "$pid" 2>/dev/null || :
    done
    cd /tmp
    case $work in /tmp/dockyard-inventory.????????) rm -rf -- "$work" ;; esac
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
unset JAVA_TOOL_OPTIONS JDK_JAVA_OPTIONS JDK_JAVAC_OPTIONS _JAVA_OPTIONS CLASSPATH
export HOME="$work" TMPDIR="$work"
mkdir bin
for tool in awk head readlink cat od timeout env ss touch; do
    ln -s "$(command -v "$tool")" "bin/$tool"
done

cat > Fixture.java <<'JAVA'
import java.net.*;
import java.nio.channels.ServerSocketChannel;

public class Fixture {
    public static void main(String[] args) throws Exception {
        try (var ipv4 = ServerSocketChannel.open(StandardProtocolFamily.INET);
             var ipv6 = ServerSocketChannel.open(StandardProtocolFamily.INET6);
             var local = ServerSocketChannel.open(StandardProtocolFamily.UNIX)) {
            ipv4.bind(new InetSocketAddress("127.0.0.1", 0));
            ipv6.bind(new InetSocketAddress("::1", 0));
            if ("jar".equals(args[0])) local.bind(UnixDomainSocketAddress.of("docker.sock"));
            System.out.println(ipv4.socket().getLocalPort() + " " + ipv6.socket().getLocalPort());
            Thread.sleep(120000);
        }
    }
}
JAVA
archive='订单 $(touch INJECTED).jar'
javac -J-XX:-UsePerfData Fixture.java
jar -J-XX:-UsePerfData --create --file "$archive" --main-class Fixture Fixture.class
java -XX:-UsePerfData -Dpassword=PRIVATE -jar "./$archive" jar --token=PRIVATE > jar.ready &
jar_pid=$!
java -XX:-UsePerfData --add-opens java.base/java.lang=ALL-UNNAMED -cp . Fixture main -jar PRIVATE.jar > main.ready &
main_pid=$!
attempts=0
while [ ! -s jar.ready ] || [ ! -s main.ready ]; do
    attempts=$((attempts + 1))
    [ "$attempts" -lt 100 ] || exit 1
    sleep 0.1
done

cat > bin/docker <<'DOCKER'
#!/bin/sh
set -eu
[ "$1" = --host ] && [ "$2" = "unix://$PWD/docker.sock" ] || exit 1
[ -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}${DOCKER_TLS_VERIFY:-}${DOCKER_CERT_PATH:-}" ] || exit 1
[ "$DOCKER_CONFIG" = /proc/self ] || exit 1
if [ -e fail ]; then
    printf '%s\n' '["abc","PRIVATE","web","exited","","","","",""]'
    printf 'PRIVATE error\n' >&2
    exit 1
fi
case "$3" in
    version)
        [ "$4" = --format ] && [ "$5" = '{{json .Server.Version}}' ] || exit 1
        printf '"27.5.1"\n' ;;
    ps)
        [ "$4" = -a ] && [ "$5" = --format ] || exit 1
        case "$6" in *'com.docker.compose.project'*'com.docker.compose.service'*) ;; *) exit 1 ;; esac
        printf '%s\n' '["a1b2c3d4e5f6","db","redis:7","running","Up 1 hour","[::]:7777-\u003e6379/tcp","demo_default","demo","db"]'
        printf '%s\n' '["abc","old","web","exited","Exited (1)","","","",""]'
        if [ -e inject ]; then
            printf '%s\n' '["aaa","unsafe","web","running","","","","bad=PRIVATE","ok"]'
            printf '%s\n' '["bbb","extra","web","running","","","","","","PRIVATE"]'
            printf '["ccc","oversized","web","running","%17000s","","","",""]\n' PRIVATE
        fi
        if [ -e many ]; then
            awk 'BEGIN {
                for (row = 1; row <= 1100; row++)
                    printf "[\"%012x\",\"db\",\"web\",\"running\",\"%2000s\",\"\",\"\",\"\",\"\"]\n", row, "Up"
            }'
        fi ;;
    *) exit 1 ;;
esac
DOCKER
chmod 700 bin/docker
sed -e "s|^PATH=.*|PATH=$work/bin|" \
    -e "s|^    for dir in /proc/.*|    for dir in /proc/$jar_pid /proc/$main_pid; do|" \
    -e "s|^    for candidate in .*|    for candidate in $work/docker.sock; do|" \
    "$source_dir/collect.sh" > isolated.sh
grep -Fxq "PATH=$work/bin" isolated.sh
grep -Fq "for dir in /proc/$jar_pid /proc/$main_pid; do" isolated.sh
grep -Fq "for candidate in $work/docker.sock; do" isolated.sh

check_java() {
    read -r ipv4 ipv6 < "$1.ready"
    awk -F '\t' -v pid="$2" -v name="$3" -v path="$4" -v cwd="$work" -v ipv4="$ipv4" -v ipv6="$ipv6" '
        $1 == "J" && $2 == pid && $3 == name && $4 == path && $5 == cwd && $6 ~ /\/java$/ &&
        ($7 == ipv4 "," ipv6 || $7 == ipv6 "," ipv4) { found = 1 }
        END { exit !found }' result
}
probe() {
    DOCKER_HOST=tcp://invalid DOCKER_CONTEXT=remote DOCKER_TLS_VERIFY=1 DOCKER_CERT_PATH=PRIVATE \
        DOCKER_CONFIG=PRIVATE sh -s < isolated.sh > result 2> errors
    [ ! -e INJECTED ] && [ ! -s errors ] && ! grep -Fq PRIVATE result || exit 1
    grep -Fxq DOCKYARD_INVENTORY_V1 result
    grep -Fxq END result
    check_java jar "$jar_pid" "$archive" "$work/$archive"
    check_java main "$main_pid" Fixture ""
}
probe
grep -Fxq "$(printf 'V\t"27.5.1"')" result
[ "$(grep -c '^D[[:space:]]' result)" = 2 ]
if grep -q '^W' result; then exit 1; fi
echo 'PASS Java JAR, main class, ss, IPv4/IPv6, local Docker'
rm bin/ss
ln -s "$(command -v ls)" bin/ls
touch inject
probe
grep -Fxq "$(printf 'W\tss_missing')" result
grep -Fxq "$(printf 'W\tdocker_format')" result
grep -Fq '"unsafe","web","running","","","","","ok"]' result
echo 'PASS /proc fallback and Docker field filtering'
touch many
probe
grep -Fxq "$(printf 'W\tlimit')" result
[ "$(wc -c < result)" -le 2097152 ]
rm many
echo 'PASS bounded output with complete records'
touch fail
probe
grep -Fxq "$(printf 'W\tdocker_version')" result
grep -Fxq "$(printf 'W\tdocker_query')" result
echo 'PASS Docker failures and error redaction'
rm bin/docker
probe
grep -Fxq "$(printf 'W\tdocker_missing')" result
echo 'PASS missing Docker'
sed 's|^inventory </dev/null$|java_process 999999999|' isolated.sh | sh -s > result
[ "$(cat result)" = "$(printf 'W\tjava_details')" ]
echo 'PASS process gone before collection'
