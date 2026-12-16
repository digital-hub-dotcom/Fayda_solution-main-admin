<?php

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, apikey');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['success' => false, 'verified' => false, 'error' => 'Method not allowed']);
    exit;
}

$autoload = __DIR__ . '/vendor/autoload.php';
if (is_file($autoload)) {
    require_once $autoload;
} else {
    foreach (['VerifyOptions.php', 'VerifyResult.php', 'Bank.php', 'BankHealth.php', 'BatchResult.php', 'ChekiException.php', 'HealthStatus.php', 'ReceiptFormat.php', 'TransportException.php', 'ChekiClient.php'] as $cls) {
        if (is_file(__DIR__ . '/' . $cls)) {
            require_once __DIR__ . '/' . $cls;
        }
    }
}

use Cheki\ChekiClient;
use Cheki\VerifyOptions;

$rawInput = file_get_contents('php://input') ?: '';
$data = json_decode($rawInput, true);
if (!is_array($data)) {
    $data = $_POST;
}

$bank = strtolower(trim((string) ($data['bank'] ?? 'telebirr')));
$reference = trim((string) ($data['reference'] ?? ''));
$accountNumber = isset($data['accountNumber']) && $data['accountNumber'] !== '' ? trim((string) $data['accountNumber']) : null;
$phoneNumber = isset($data['phoneNumber']) && $data['phoneNumber'] !== '' ? trim((string) $data['phoneNumber']) : null;
$qrData = isset($data['qrData']) && $data['qrData'] !== '' ? trim((string) $data['qrData']) : null;

if ($reference === '' && $qrData === null) {
    http_response_code(400);
    echo json_encode(['success' => false, 'verified' => false, 'error' => 'Transaction reference is required']);
    exit;
}

$options = (new VerifyOptions())
    ->withBaseUrl('https://cheki.et')
    ->withTimeout(25)
    ->withMaxRetries(1);

$client = new ChekiClient($options);
$res = $client->verify($bank, $reference, $accountNumber, $phoneNumber, $qrData);

echo json_encode([
    'success' => $res->success,
    'verified' => $res->isVerified(),
    'decodedOnly' => $res->decodedOnly,
    'parsed' => $res->parsed,
    'bank' => $res->bank ?? $bank,
    'reference' => $res->reference ?? $reference,
    'amount' => $res->amount,
    'currency' => $res->currency ?? 'ETB',
    'senderName' => $res->senderName,
    'receiverName' => $res->receiverName,
    'receiverAccount' => $res->receiverAccount,
    'orderId' => $res->orderId,
    'fallbackUrl' => $res->fallbackUrl,
    'checkedUrl' => $res->checkedUrl,
    'httpStatus' => $res->httpStatus,
    'error' => $res->error,
]);
