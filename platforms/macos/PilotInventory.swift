import Foundation
import CryptoKit

struct PilotInventory: Decodable {
    let team: String
    let addresses: [String]
    let gateway_sha256: String
    let extension_sha256: String

    func matchesExecutables(gateway: URL, proxy: URL) throws -> Bool {
        func digest(_ file: URL) throws -> String {
            let bytes = try Data(contentsOf: file, options: .mappedIfSafe)
            return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        }
        return try digest(gateway) == gateway_sha256 && digest(proxy) == extension_sha256
    }
}
