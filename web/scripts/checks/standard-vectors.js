// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');

const hex = (text) => Buffer.from(text, 'hex');

const PASSKEY = {
  registration: {
    challenge: '00c30fb78531c464d2b6771dab8d7b603c01162f2fa486bea70f283ae556e130',
    credentialId: 'f91f391db4c9b2fde0ea70189cba3fb63f579ba6122b33ad94ff3ec330084be4',
    clientDataJSON: '7b2274797065223a22776562617574686e2e637265617465222c226368616c6c656e6765223a22414d4d507434557878475453746e63647134313759447742466938767049612d7077386f4f755657345441222c226f726967696e223a2268747470733a2f2f6578616d706c652e6f7267222c2263726f73734f726967696e223a66616c73652c22657874726144617461223a22636c69656e74446174614a534f4e206d617920626520657874656e6465642077697468206164646974696f6e616c206669656c647320696e20746865206675747572652c207375636820617320746869733a20426b5165446a646354427258426941774a544c453551227d',
    attestationObject: 'a363666d74646e6f6e656761747453746d74a068617574684461746158a4bfabc37432958b063360d3ad6461c9c4735ae7f8edd46592a5e0f01452b2e4b559000000008446ccb9ab1db374750b2367ff6f3a1f0020f91f391db4c9b2fde0ea70189cba3fb63f579ba6122b33ad94ff3ec330084be4a5010203262001215820afefa16f97ca9b2d23eb86ccb64098d20db90856062eb249c33a9b672f26df61225820930a56b87a2fca66334b03458abf879717c12cc68ed73290af2e2664796b9220',
  },
  authentication: {
    challenge: '39c0e7521417ba54d43e8dc95174f423dee9bf3cd804ff6d65c857c9abf4d408',
    authenticatorData: 'bfabc37432958b063360d3ad6461c9c4735ae7f8edd46592a5e0f01452b2e4b51900000000',
    clientDataJSON: '7b2274797065223a22776562617574686e2e676574222c226368616c6c656e6765223a224f63446e55685158756c5455506f334a5558543049393770767a7a59425039745a63685879617630314167222c226f726967696e223a2268747470733a2f2f6578616d706c652e6f7267222c2263726f73734f726967696e223a66616c73657d',
    signature: '3046022100f50a4e2e4409249c4a853ba361282f09841df4dd4547a13a87780218deffcd380221008480ac0f0b93538174f575bf11a1dd5d78c6e486013f937295ea13653e331e87',
  },
  crossOriginClientData: '7b2274797065223a22776562617574686e2e637265617465222c226368616c6c656e6765223a224f2d57717a514e5463554a484930437257576e7951504859647862694332674872434d475666704c4f306b222c226f726967696e223a2268747470733a2f2f6578616d706c652e6f7267222c2263726f73734f726967696e223a747275652c22657874726144617461223a22636c69656e74446174614a534f4e206d617920626520657874656e6465642077697468206164646974696f6e616c206669656c647320696e20746865206675747572652c207375636820617320746869733a207a5a7175457444523944577170573574425754467567227d',
};

async function standardVectorChecks({ check }) {
  await check('standards: the authenticator codes are those of RFC 4226 (appendix D) and RFC 6238 (appendix B, SHA-1)', () => {
    const totp = require('../../server/lib/totp');
    const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
    assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const counters = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    counters.forEach((code, i) => assert.equal(totp.hotp(secret, i), code, `counter ${i}`));
    const times = { 59: '94287082', 1111111109: '07081804', 1111111111: '14050471', 1234567890: '89005924', 2000000000: '69279037', 20000000000: '65353130' };
    for (const [seconds, code] of Object.entries(times)) {
      const now = Number(seconds) * 1000;
      assert.equal(totp.hotp(secret, totp.stepAt(now), 8), code, `${seconds} s`);
      assert.equal(totp.verify(secret, code.slice(2), { now }), totp.stepAt(now), `${seconds} s, 6 digits`);
    }
  });

  await check('standards: a passkey of the W3C WebAuthn Level 3 test vectors (16.2, 16.4) is read and its signature holds, and a changed one, another site, a frame of another site or no check of the person is refused', () => {
    const W = require('../../server/lib/webauthn');
    const { decodeCbor } = require('../../server/lib/cbor');
    const code = (fn) => {
      try {
        fn();
        return 'ok';
      } catch (err) {
        return err.code;
      }
    };
    const { registration: reg, authentication: get } = PASSKEY;
    const site = { origins: ['https://example.org'] };
    const made = W.readClientData(hex(reg.clientDataJSON), { type: 'webauthn.create', ...site });
    assert.equal(made.challenge, W.b64url(hex(reg.challenge)));
    const object = decodeCbor(hex(reg.attestationObject), 0).value;
    const data = W.parseAuthData(Buffer.from(object.get('authData')));
    assert.ok(data.credentialId.equals(hex(reg.credentialId)));
    assert.equal(code(() => W.assertRpId(data, 'example.org')), 'ok');
    assert.equal(code(() => W.assertRpId(data, 'example.com')), 'passkey_wrong_site');
    const key = W.coseToJwk(data.cose);
    assert.equal(key.alg, -7);

    const signedIn = W.readClientData(hex(get.clientDataJSON), { type: 'webauthn.get', ...site });
    assert.equal(signedIn.challenge, W.b64url(hex(get.challenge)));
    const auth = hex(get.authenticatorData);
    const signed = Buffer.concat([auth, W.sha256(hex(get.clientDataJSON))]);
    assert.equal(W.verifySignature(key, signed, hex(get.signature)), true);
    const changed = Buffer.from(signed);
    changed[33] ^= 1;
    assert.equal(W.verifySignature(key, changed, hex(get.signature)), false);

    assert.equal(code(() => W.assertFlags(W.parseAuthData(auth))), 'passkey_not_verified', 'this vector has no check of the person (UV)');
    assert.equal(code(() => W.readClientData(hex(get.clientDataJSON), { type: 'webauthn.create', ...site })), 'bad_passkey_data');
    assert.equal(code(() => W.readClientData(hex(get.clientDataJSON), { type: 'webauthn.get', origins: ['https://example.com'] })), 'passkey_wrong_site');
    assert.equal(code(() => W.readClientData(hex(PASSKEY.crossOriginClientData), { type: 'webauthn.create', ...site })), 'passkey_wrong_site');
  });

  await check('standards: sealed data is AES-256-GCM as in the GCM specification (test case 14), and a changed byte does not open', () => {
    const vault = require('../../server/lib/vault');
    const sealed = Buffer.concat([Buffer.from('SCXE1'), Buffer.alloc(12), hex('d0d1c8a799996bf0265b98b5d48ab919'), hex('cea7403d4d606b6e074ec5d3baf39d18')]);
    assert.ok(vault.openBuffer(Buffer.alloc(32), sealed).equals(Buffer.alloc(16)));
    for (const at of [5, 17, 40]) {
      const changed = Buffer.from(sealed);
      changed[at] ^= 1;
      assert.throws(() => vault.openBuffer(Buffer.alloc(32), changed));
    }
  });
}

module.exports = { standardVectorChecks };
