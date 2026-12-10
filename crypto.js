// Szyfrowanie kopii zapasowej w przeglądarce (PBKDF2-SHA256 + AES-GCM)
// Bez zewnętrznych bibliotek - natywne Web Crypto API

const PBKDF2_ITERATIONS = 150000;

function bufToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBuf(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function deriveAesKey(password, salt) {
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
      salt: salt,
      iterations: PBKDF2_ITERATIONS,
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
  const key = await deriveAesKey(password, salt);

  const enc = new TextEncoder();
  const plaintext = enc.encode(JSON.stringify(dataObj));

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv },
    key,
    plaintext
  );

  return JSON.stringify({
    format: 'moje-biuro-pwa-enc-v1',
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
  let parsed;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    throw new Error('Nieprawidłowy format pliku kopii zapasowej.');
  }

  if (parsed.format !== 'moje-biuro-pwa-enc-v1' || !parsed.salt || !parsed.iv || !parsed.data) {
    throw new Error('Nieobsługiwany nagłówek pliku kopii.');
  }

  const salt = new Uint8Array(base64ToBuf(parsed.salt));
  const iv = new Uint8Array(base64ToBuf(parsed.iv));
  const ciphertext = base64ToBuf(parsed.data);

  const key = await deriveAesKey(password, salt);

  try {
    const decryptedBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv },
      key,
      ciphertext
    );
    const dec = new TextDecoder();
    return JSON.parse(dec.decode(decryptedBuf));
  } catch {
    throw new Error('Błędne hasło lub uszkodzony plik kopii!');
  }
}
