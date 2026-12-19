// Szyfrowanie kopii zapasowej w przeglądarce (PBKDF2-SHA256 + AES-GCM)
// Bez zewnętrznych bibliotek - natywne Web Crypto API

const DEFAULT_PBKDF2_ITERATIONS = 600000;
const LEGACY_PBKDF2_ITERATIONS = 150000;
const MAX_BACKUP_TEXT_LENGTH = 100 * 1024 * 1024;
const MIN_PBKDF2_ITERATIONS = 100000;
const MAX_PBKDF2_ITERATIONS = 1000000;

function bufToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000; // 32 KB — bezpieczne dla stosu i pamięci
  const chunks = [];
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function base64ToBuf(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

// Hasła z polskimi znakami mogą mieć różną reprezentację Unicode (NFC/NFD) zależnie
// od urządzenia. Nowe kopie zawsze szyfrujemy hasłem w NFC; przy odczycie próbujemy
// NFC, a potem postać surową (zgodność ze starymi plikami).
function passwordCandidates(password) {
  const nfc = String(password).normalize('NFC');
  return nfc === password ? [nfc] : [nfc, password];
}

async function deriveAesKey(password, salt, iterations) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBackupObject(dataObj, password) {
  if (!password || password.length < 1) {
    throw new Error('Hasło nie może być puste.');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = DEFAULT_PBKDF2_ITERATIONS;
  const key = await deriveAesKey(passwordCandidates(password)[0], salt, iterations);

  const enc = new TextEncoder();
  const plaintext = enc.encode(JSON.stringify(dataObj));

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );

  return JSON.stringify({
    format: 'moje-biuro-pwa-enc-v1',
    iterations,
    created_at: new Date().toISOString(),
    salt: bufToBase64(salt),
    iv: bufToBase64(iv),
    data: bufToBase64(ciphertext)
  }, null, 2);
}

export async function decryptBackupFileText(fileText, password) {
  if (!password || password.length < 1) {
    throw new Error('Podaj hasło do odszyfrowania pliku.');
  }
  if (typeof fileText !== 'string' || fileText.length > MAX_BACKUP_TEXT_LENGTH) {
    throw new Error('Plik kopii jest zbyt duży lub ma nieprawidłowy format.');
  }
  let parsed;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    throw new Error('Nieprawidłowy format pliku bazy danych.');
  }

  if (parsed.format !== 'moje-biuro-pwa-enc-v1' || !parsed.salt || !parsed.iv || !parsed.data) {
    throw new Error('Nieobsługiwany nagłówek pliku bazy.');
  }

  const iterations = parsed.iterations == null ? LEGACY_PBKDF2_ITERATIONS : Number(parsed.iterations);
  if (!Number.isSafeInteger(iterations) || iterations < MIN_PBKDF2_ITERATIONS || iterations > MAX_PBKDF2_ITERATIONS) {
    throw new Error('Plik zawiera nieprawidłowe parametry szyfrowania.');
  }
  let salt;
  let iv;
  let ciphertext;
  try {
    salt = new Uint8Array(base64ToBuf(parsed.salt));
    iv = new Uint8Array(base64ToBuf(parsed.iv));
    ciphertext = base64ToBuf(parsed.data);
  } catch {
    throw new Error('Plik kopii zawiera nieprawidłowe dane binarne.');
  }
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.byteLength < 16) {
    throw new Error('Plik kopii jest uszkodzony lub ma nieprawidłowe parametry.');
  }

  let decryptedBuf = null;
  for (const candidate of passwordCandidates(password)) {
    const key = await deriveAesKey(candidate, salt, iterations);
    try {
      decryptedBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
      break;
    } catch {
      decryptedBuf = null;
    }
  }
  if (!decryptedBuf) throw new Error('Błędne hasło lub uszkodzony plik bazy!');
  try {
    return JSON.parse(new TextDecoder().decode(decryptedBuf));
  } catch {
    throw new Error('Plik został odszyfrowany, ale jego zawartość jest uszkodzona.');
  }
}
