#!/usr/bin/env bash
# Sets up a test website (MariaDB + PHP's built-in server, installed in a sub-directory)
# and runs tests/website-e2e.js against it.
#
#   DB_ROOT="mysql -uroot" NODE_PATH=/path/to/node_modules tests/run-website-e2e.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-8088}"
DB="${DB_NAME:-fr_e2e}"
DB_ROOT="${DB_ROOT:-mysql -uroot}"
DOCROOT="$(mktemp -d)"
SITE="$DOCROOT/results"

$DB_ROOT -e "DROP DATABASE IF EXISTS $DB; CREATE DATABASE $DB CHARACTER SET utf8mb4;
  CREATE USER IF NOT EXISTS 'fr_e2e'@'localhost' IDENTIFIED BY 'fr_e2e'; GRANT ALL ON $DB.* TO 'fr_e2e'@'localhost';
  CREATE TABLE $DB.someone_elses_table (id INT);"
cp -r "$HERE/web" "$SITE"
# Port $PORT: like Apache with URL rewriting (short addresses /results/<competition>).
php -S "127.0.0.1:$PORT" -t "$DOCROOT" "$HERE/tests/router.php" >"$DOCROOT/php.log" 2>&1 &
PHP_PID=$!
# Port $PORT2: no rewriting (addresses /results/index.php/<competition>).
PORT2=$((PORT + 1))
php -S "127.0.0.1:$PORT2" -t "$DOCROOT" >"$DOCROOT/php2.log" 2>&1 &
PHP2_PID=$!
trap 'kill $PHP_PID $PHP2_PID 2>/dev/null || true' EXIT
sleep 1

OUT=$(curl -s -X POST "http://127.0.0.1:$PORT/results/install.php" \
  --data-urlencode "base_url=http://127.0.0.1:$PORT/results" -d site_title=FreestyleResults \
  -d db_host=127.0.0.1 -d db_port=3306 -d "db_name=$DB" -d db_user=fr_e2e -d db_pass=fr_e2e -d prefix=fr_ \
  -d mail_test=1 -d email=owner@example.com)
echo "$OUT" | grep -q "Check your email" || { echo "Install failed"; echo "$OUT" | grep -o 'alert[^<]*<' ; exit 1; }
echo "Website installed at http://127.0.0.1:$PORT/results (tables: $($DB_ROOT -N -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$DB' AND table_name LIKE 'fr\\_%'"))"

WEB_URL="http://127.0.0.1:$PORT/results" WEB_URL_PLAIN="http://127.0.0.1:$PORT2/results" MAIL_LOG="$SITE/data/mail.log" OWNER_EMAIL=owner@example.com \
  node "$HERE/tests/website-e2e.js"

# ---- Upgrading a website installed before competition addresses (schema 1 → 2) ----
OLD="$DOCROOT/old"
OLD_REF="${OLD_REF:-17add3b}"
if git -C "$HERE" cat-file -e "$OLD_REF:web/index.php" 2>/dev/null; then
  ODB="${DB}_old"
  $DB_ROOT -e "DROP DATABASE IF EXISTS $ODB; CREATE DATABASE $ODB CHARACTER SET utf8mb4; GRANT ALL ON $ODB.* TO 'fr_e2e'@'localhost';"
  mkdir -p "$OLD" && git -C "$HERE" archive "$OLD_REF" web | tar -x -C "$OLD" && mv "$OLD/web" "$OLD/site"
  curl -s -X POST "http://127.0.0.1:$PORT2/old/site/install.php" --data-urlencode "base_url=http://127.0.0.1:$PORT2/old/site" -d site_title=Old \
    -d db_host=127.0.0.1 -d "db_name=$ODB" -d db_user=fr_e2e -d db_pass=fr_e2e -d prefix=fr_ -d mail_test=1 -d email=old@example.com | grep -q "Check your email"
  $DB_ROOT "$ODB" -e "INSERT INTO fr_server (id, publisher_user_id, name, created_at) VALUES (1, 1, 'Old laptop', NOW());
    INSERT INTO fr_competition (server_id, id, name, start_date, is_public, competition_type, synced_at) VALUES
      (1, '11111111-1111-4111-8111-111111111111', 'Vuoksi Rodeo', '2025-06-01', 1, 'national', NOW());"
  # New code over the old installation (config.php is kept).
  cp -r "$HERE/web/." "$OLD/site/"
  sleep 3   # PHP opcache re-reads changed files after 2 seconds
  CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT2/old/site/index.php/vuoksi-rodeo")
  VER=$($DB_ROOT -N "$ODB" -e "SELECT value FROM fr_setting WHERE name='schema_version'")
  SLUG=$($DB_ROOT -N "$ODB" -e "SELECT slug FROM fr_competition_page WHERE competition_id='11111111-1111-4111-8111-111111111111'")
  [ "$VER" = "2" ] && [ "$SLUG" = "vuoksi-rodeo" ] && [ "$CODE" = "200" ] \
    && echo "  ✓ an older website is upgraded (schema $VER) and its published competition gets /$SLUG" \
    || { echo "  ✗ upgrade failed: schema=$VER slug=$SLUG http=$CODE"; exit 1; }
else
  echo "  (upgrade test skipped: $OLD_REF not in git)"
fi
if grep -i "fatal\|warning\|notice\|deprecated" "$DOCROOT/php.log" "$DOCROOT/php2.log"; then echo "PHP reported problems (above)"; exit 1; fi
echo "PHP log clean."
