<?php
function fibercore_verify_signature(string $rawBody, string $header, array $secrets, int $tolerance = 300): bool {
    $t = null; $sigs = [];
    foreach (explode(',', $header) as $part) {
        [$k, $v] = array_pad(explode('=', trim($part), 2), 2, '');
        if ($k === 't') { $t = (int) $v; } elseif ($k === 'v1') { $sigs[] = $v; }
    }
    if ($t === null || !$sigs || abs(time() - $t) > $tolerance) { return false; }
    foreach ($secrets as $secret) {
        $expected = hash_hmac('sha256', $t . '.' . $rawBody, $secret);
        foreach ($sigs as $sig) { if (hash_equals($expected, $sig)) { return true; } }
    }
    return false;
}
// self-test
$s = 'whsec_test'; $b = '{"id":"1"}'; $t = time();
$h = "t=$t,v1=" . hash_hmac('sha256', "$t.$b", $s);
assert(fibercore_verify_signature($b, $h, [$s]) === true);
assert(fibercore_verify_signature('{"id":"2"}', $h, [$s]) === false);
assert(fibercore_verify_signature($b, $h, ['x', $s]) === true);
echo fibercore_verify_signature($b, $h, [$s]) && !fibercore_verify_signature('x', $h, [$s]) ? "php verify OK\n" : "FAIL\n";
