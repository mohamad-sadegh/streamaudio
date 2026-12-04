"""SAE1 sealed recordings.

File layout (little-endian X25519, RFC 7748):
  magic SAE1 (4) | ephemeral public key (32) | nonce (12) | AES-256-GCM ciphertext||tag

The content key is HKDF-SHA256(shared, salt=32 zero bytes, info=b"sa-rec-v1").
The phone holds only the publisher public key. The private key stays on the server.
"""

from __future__ import annotations

import base64
import os

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey,
    X25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

MAGIC = b"SAE1"
HEADER_LEN = 4 + 32 + 12
HKDF_INFO = b"sa-rec-v1"


def generate_private_b64() -> str:
    key = X25519PrivateKey.generate()
    raw = key.private_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PrivateFormat.Raw,
        encryption_algorithm=serialization.NoEncryption(),
    )
    return base64.b64encode(raw).decode("ascii")


def public_b64_from_private(private_b64: str) -> str:
    key = X25519PrivateKey.from_private_bytes(_b64_32(private_b64))
    raw = key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return base64.b64encode(raw).decode("ascii")


def open_sae(private_b64: str, blob: bytes) -> bytes:
    if len(blob) < HEADER_LEN + 16 or not blob.startswith(MAGIC):
        raise ValueError("فایل رمزشده نامعتبر است")
    eph_pub = blob[4:36]
    nonce = blob[36:48]
    ciphertext = blob[48:]
    private = X25519PrivateKey.from_private_bytes(_b64_32(private_b64))
    shared = private.exchange(X25519PublicKey.from_public_bytes(eph_pub))
    content_key = _derive(shared)
    try:
        return AESGCM(content_key).decrypt(nonce, ciphertext, None)
    except Exception as err:  # noqa: BLE001
        raise ValueError("رمزگشایی فایل ممکن نشد") from err


def seal_sae(public_b64: str, plaintext: bytes) -> bytes:
    """Test helper. Devices seal; the server only opens."""
    server_pub = X25519PublicKey.from_public_bytes(_b64_32(public_b64))
    ephemeral = X25519PrivateKey.generate()
    eph_raw = ephemeral.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    shared = ephemeral.exchange(server_pub)
    nonce = os.urandom(12)
    ciphertext = AESGCM(_derive(shared)).encrypt(nonce, plaintext, None)
    return MAGIC + eph_raw + nonce + ciphertext


def _derive(shared: bytes) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=None,
        info=HKDF_INFO,
    ).derive(shared)


def _b64_32(value: str) -> bytes:
    raw = base64.b64decode(value.strip(), validate=True)
    if len(raw) != 32:
        raise ValueError("کلید ضبط نامعتبر است")
    return raw
