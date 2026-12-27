// A software WebAuthn authenticator for tests. It builds the JSON a browser
// would post after navigator.credentials.create() / get(), so tests can run
// the real verification code with a chosen origin and user-verification flag.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'

const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url')
const sha256 = (b: Uint8Array | string): Buffer => createHash('sha256').update(b).digest()

// Only the CBOR needed for a "none" attestation object and an EC2 COSE key.
type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>
function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n])
  if (n < 256) return Buffer.from([(major << 5) | 24, n])
  return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff])
}
function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v])
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])])
}

export interface CeremonyOpts {
  challenge: string
  origin: string
  rpId: string
  userVerified?: boolean
}

export class SoftAuthenticator {
  readonly credentialId = b64u(randomBytes(16))
  private readonly privateKey: KeyObject
  private readonly publicKey: KeyObject
  private counter = 0

  constructor() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    this.privateKey = pair.privateKey
    this.publicKey = pair.publicKey
  }

  private authData(rpId: string, userVerified: boolean, attested: boolean): Buffer {
    // UP = 0x01, UV = 0x04, AT = 0x40
    const flags = 0x01 | (userVerified ? 0x04 : 0) | (attested ? 0x40 : 0)
    const count = Buffer.alloc(4)
    count.writeUInt32BE(++this.counter)
    const parts = [sha256(rpId), Buffer.from([flags]), count]
    if (attested) {
      const jwk = this.publicKey.export({ format: 'jwk' })
      const cose = new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x as string, 'base64url')],
        [-3, Buffer.from(jwk.y as string, 'base64url')],
      ])
      const id = Buffer.from(this.credentialId, 'base64url')
      const idLength = Buffer.alloc(2)
      idLength.writeUInt16BE(id.length)
      parts.push(Buffer.alloc(16), idLength, id, cbor(cose))
    }
    return Buffer.concat(parts)
  }

  private clientData(type: string, o: CeremonyOpts): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge: o.challenge, origin: o.origin, crossOrigin: false }))
  }

  register(o: CeremonyOpts): Record<string, unknown> {
    const authData = this.authData(o.rpId, o.userVerified ?? true, true)
    const attestationObject = cbor(new Map<Cbor, Cbor>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', authData],
    ]))
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(this.clientData('webauthn.create', o)),
        attestationObject: b64u(attestationObject),
        transports: ['internal'],
      },
    }
  }

  assert(o: CeremonyOpts): Record<string, unknown> {
    const authData = this.authData(o.rpId, o.userVerified ?? true, false)
    const clientDataJSON = this.clientData('webauthn.get', o)
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), this.privateKey)
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
      },
    }
  }
}
