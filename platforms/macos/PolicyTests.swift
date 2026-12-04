import Foundation
import Network
import Security

@main
struct PolicyTests {
    static func verifyInventory() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let gateway = directory.appendingPathComponent("gateway")
        let proxy = directory.appendingPathComponent("proxy")
        try Data("abc".utf8).write(to: gateway)
        try Data().write(to: proxy)
        let inventory = PilotInventory(team: "1TEST23456", addresses: [],
                                      gateway_sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                                      extension_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        let valid = try inventory.matchesExecutables(gateway: gateway, proxy: proxy)
        let wrongGateway = try inventory.matchesExecutables(gateway: proxy, proxy: proxy)
        let wrongProxy = try inventory.matchesExecutables(gateway: gateway, proxy: gateway)
        precondition(valid && !wrongGateway && !wrongProxy)
    }

    static func main() throws {
        try verifyInventory()
        let signer = NativePolicy.signingRequirement(team: "1TEST23456", identifier: "ai.yourmood.moodring")
        var requirement: SecRequirement?
        precondition(SecRequirementCreateWithString(signer as CFString, [], &requirement) == errSecSuccess)
        let destination = NativeDestination(host: "api.example.com", port: 443, addresses: ["203.0.113.10", "2001:db8::10"])
        let policy = NativePolicy(version: 1, gateway_port: 8766, gateway_ca_der: Data(),
                                  team: "", max_flows: 32, destinations: [destination])
        let ipv4 = try policy.destination(host: "203.0.113.10", port: 443)
        let ipv6 = try policy.destination(host: "2001:0db8:0:0:0:0:0:10", port: 443)
        let unrelated = try policy.destination(host: "api.example.com.evil.test", port: 443)
        precondition(ipv4?.host == "api.example.com")
        precondition(ipv6?.host == "api.example.com")
        precondition(unrelated == nil)
        do {
            _ = try policy.destination(host: "203.0.113.10", port: 8443)
            fatalError("alternate covered port was accepted")
        } catch NetworkPolicyError.ambiguous_destination {}
        let overlapping = NativePolicy(version: 1, gateway_port: 8766, gateway_ca_der: Data(),
                                       team: "", max_flows: 32,
                                       destinations: [destination, NativeDestination(host: "other.example.com", port: 443, addresses: ["203.0.113.10"])])
        do {
            _ = try overlapping.destination(host: "203.0.113.10", port: 443)
            fatalError("ambiguous shared address was accepted")
        } catch NetworkPolicyError.ambiguous_destination {}
        precondition(!policy.matches(audit_token: nil, requirement: NativePolicy.clientRequirement))
        do {
            try policy.validate()
            fatalError("unsigned gateway policy was accepted")
        } catch NetworkPolicyError.invalid_native_policy {}
        print("macos policy tests passed; native activation remains unverified")
    }
}
