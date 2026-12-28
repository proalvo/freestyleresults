<?php
// Router for PHP's built-in server that behaves like Apache with the website's
// .htaccess (mod_rewrite on): existing files are served, everything else under the
// site folder goes to its index.php, and FR_REWRITE is set.
//   php -S 127.0.0.1:8088 -t <docroot> tests/router.php
$_SERVER['FR_REWRITE'] = '1';
$path = rawurldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH));
$root = rtrim($_SERVER['DOCUMENT_ROOT'], '/');
$file = $root . $path;
if (preg_match('#/(lib|pages|data)/#', $path) || preg_match('#/config\.php$#', $path)) { http_response_code(404); return true; }
$run = function (string $script, string $scriptName) {
    $_SERVER['SCRIPT_FILENAME'] = $script;
    $_SERVER['SCRIPT_NAME'] = $scriptName;
    $_SERVER['PHP_SELF'] = $scriptName;
    chdir(dirname($script));
    require $script;
    return true;
};
if (is_file($file)) {
    return str_ends_with($file, '.php') ? $run($file, $path) : false;
}
if (is_dir($file) && is_file(rtrim($file, '/') . '/index.php')) {
    return $run(rtrim($file, '/') . '/index.php', rtrim($path, '/') . '/index.php');
}
// The site folder: the first path segment with an index.php (e.g. /results).
if (preg_match('#^/([^/]+)/#', $path . '/', $m) && is_file("$root/{$m[1]}/index.php")) {
    return $run("$root/{$m[1]}/index.php", "/{$m[1]}/index.php");
}
http_response_code(404);
return true;
