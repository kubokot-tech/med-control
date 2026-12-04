import CryptoKit
import Foundation
import LocalAuthentication
import Security

// Only an encrypted session leaves this process. The enclave key is bound to the
// current fingerprint set and cannot be used on another Mac.
struct Envelope: Codable {
    let protectedKey: Data
    let ephemeralPublicKey: Data
    let ciphertext: Data
}

enum Failure: Error { case unavailable, invalid }

func sessionKey(_ shared: SharedSecret) -> SymmetricKey {
    shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(),
        sharedInfo: Data("MedControl desktop session v1".utf8), outputByteCount: 32)
}

func run() throws -> Data {
    let context = LAContext()
    context.localizedFallbackTitle = ""
    context.localizedReason = Locale.preferredLanguages.first?.hasPrefix("ru") == true
        ? "Открыть МедКонтроль" : "Unlock MedControl"
    guard SecureEnclave.isAvailable,
          context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
          context.biometryType == .touchID else { throw Failure.unavailable }
    let mode = CommandLine.arguments.last
    if mode == "available" { return Data("yes".utf8) }
    let input = FileHandle.standardInput.readDataToEndOfFile()
    if mode == "seal" || mode == "enroll" {
        guard let acl = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.privateKeyUsage, .biometryCurrentSet], nil) else { throw Failure.unavailable }
        let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: acl, authenticationContext: context)
        let ephemeral = P256.KeyAgreement.PrivateKey()
        let shared = try ephemeral.sharedSecretFromKeyAgreement(with: key.publicKey)
        if mode == "enroll" {
            // Require a fingerprint before switching the existing session to Touch ID.
            _ = try key.sharedSecretFromKeyAgreement(with: ephemeral.publicKey)
        }
        let box = try AES.GCM.seal(input, using: sessionKey(shared))
        guard let ciphertext = box.combined else { throw Failure.invalid }
        return try JSONEncoder().encode(Envelope(protectedKey: key.dataRepresentation,
            ephemeralPublicKey: ephemeral.publicKey.x963Representation, ciphertext: ciphertext))
    }
    guard mode == "open" else { throw Failure.invalid }
    let envelope = try JSONDecoder().decode(Envelope.self, from: input)
    let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: envelope.protectedKey,
        authenticationContext: context)
    let peer = try P256.KeyAgreement.PublicKey(x963Representation: envelope.ephemeralPublicKey)
    let shared = try key.sharedSecretFromKeyAgreement(with: peer)
    return try AES.GCM.open(AES.GCM.SealedBox(combined: envelope.ciphertext), using: sessionKey(shared))
}

do { FileHandle.standardOutput.write(try run()) } catch { exit(1) }
