import Foundation
import Network
import Security

enum NetworkPolicyError: String, Error {
    case invalid_native_policy
    case ambiguous_destination
    case gateway_unavailable
    case gateway_refused
}

struct NativeDestination: Codable {
    let host: String
    let port: UInt16
    let addresses: [String]
}

struct NativePolicy: Codable {
    static let pilotHost = "echo.moodring.yourmood.ai"
    // CodeDirectory hash of the qualified arm64 Claude Code 2.1.330 executable.
    static let clientRequirement = "anchor apple generic and identifier \"com.anthropic.claude-code\" and certificate leaf[subject.OU] = Q6L2SF6YDW and cdhash H\"72dc4388a73c2bc05b7140fab3a794ed70d6bf63\""

    let version: Int
    let gateway_port: UInt16
    let gateway_ca_der: Data
    let team: String
    static func signingRequirement(team: String, identifier: String) -> String {
        "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"\(team)\" and identifier \"\(identifier)\""
    }
    var gateway_requirement: String {
        Self.signingRequirement(team: team, identifier: "ai.yourmood.moodring.gateway")
    }
    let max_flows: Int
    let destinations: [NativeDestination]

    func validate() throws {
        guard version == 1, gateway_port != 0, (1...128).contains(max_flows),
              destinations.count == 1, destinations[0].host == Self.pilotHost, destinations[0].port == 443,
              SecCertificateCreateWithData(nil, gateway_ca_der as CFData) != nil,
              team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else {
            throw NetworkPolicyError.invalid_native_policy
        }
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(gateway_requirement as CFString, [], &requirement) == errSecSuccess else {
            throw NetworkPolicyError.invalid_native_policy
        }
        var hosts = Set<String>()
        for destination in destinations {
            guard destination.port != 0, destination.host.utf8.count <= 253,
                  destination.host.split(separator: ".", omittingEmptySubsequences: false).allSatisfy({ label in
                      !label.isEmpty && label.count <= 63 && label.first != "-" && label.last != "-" &&
                      label.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 })
                  }), hosts.insert(destination.host).inserted,
                  !destination.addresses.isEmpty, destination.addresses.count <= 64,
                  destination.addresses.allSatisfy({ address in
                      if let ip = IPv4Address(address) { return ip.rawValue[0] != 0 && ip.rawValue[0] != 127 }
                      if let ip = IPv6Address(address) { return ip != .loopback && ip != .any }
                      return false
                  }) else { throw NetworkPolicyError.invalid_native_policy }
        }
    }

    func destination(host: String, port: UInt16) throws -> NativeDestination? {
        let matches = destinations.filter { destination in
            destination.host == host || destination.addresses.contains { canonical($0) == canonical(host) }
        }
        guard matches.count <= 1 else { throw NetworkPolicyError.ambiguous_destination }
        guard let destination = matches.first else { return nil }
        guard destination.port == port else { throw NetworkPolicyError.ambiguous_destination }
        return destination
    }

    private func canonical(_ address: String) -> String {
        if let ip = IPv4Address(address) { return ip.debugDescription }
        if let ip = IPv6Address(address) { return ip.debugDescription }
        return address
    }

    func matches(audit_token: Data?, requirement expression: String) -> Bool {
        guard let audit_token else { return false }
        var code: SecCode?
        let attributes = [kSecGuestAttributeAudit: audit_token] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess,
              let code else { return false }
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(expression as CFString, [], &requirement) == errSecSuccess,
              let requirement else { return false }
        return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
    }
}
