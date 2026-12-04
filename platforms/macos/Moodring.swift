import SwiftUI
import NetworkExtension
import SystemExtensions
import Security

private let providerID = "ai.yourmood.moodring.proxy"
private enum PilotError: Error { case incomplete, approval, stale, invalidSignature }

private final class ExtensionRequest: NSObject, OSSystemExtensionRequestDelegate {
    private var continuation: CheckedContinuation<Void, Error>?

    func submit(enable: Bool) async throws {
        let request = enable
            ? OSSystemExtensionRequest.activationRequest(forExtensionWithIdentifier: providerID, queue: .main)
            : OSSystemExtensionRequest.deactivationRequest(forExtensionWithIdentifier: providerID, queue: .main)
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            request.delegate = self
            OSSystemExtensionManager.shared.submitRequest(request)
        }
    }

    func requestNeedsUserApproval(_ request: OSSystemExtensionRequest) {}
    func request(_ request: OSSystemExtensionRequest, actionForReplacingExtension existing: OSSystemExtensionProperties,
                 withExtension candidate: OSSystemExtensionProperties) -> OSSystemExtensionRequest.ReplacementAction {
        .cancel // Pilot upgrades require explicit teardown of the previous build.
    }
    func request(_ request: OSSystemExtensionRequest, didFinishWithResult result: OSSystemExtensionRequest.Result) {
        if result == .completed { continuation?.resume() } else { continuation?.resume(throwing: PilotError.approval) }
        continuation = nil
    }
    func request(_ request: OSSystemExtensionRequest, didFailWithError error: Error) {
        continuation?.resume(throwing: error)
        continuation = nil
    }
}

@MainActor
private final class Pilot: ObservableObject {
    @Published var status = "Check status or enable a synthetic receiver session."
    @Published var busy = false
    @Published var caseID = ""
    private let systemExtension = ExtensionRequest()
    private var worker: Process?
    private var lifetime: Pipe?
    private let files = FileManager.default
    private let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("ai.yourmood.moodring/session")

    private func managers() async throws -> [NETransparentProxyManager] {
        let managers: [NETransparentProxyManager] = try await withCheckedThrowingContinuation { continuation in
            NETransparentProxyManager.loadAllFromPreferences { values, error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: values ?? []) }
            }
        }
        return managers.filter { ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == providerID }
    }

    func refresh() async throws {
        let list = try await managers()
        guard list.count <= 1 else { throw PilotError.stale }
        guard let manager = list.first else { status = "Routing off"; return }
        status = manager.connection.status == .connected && worker?.isRunning == true
            ? "Pilot route connected. Check receiver delivery for this case."
            : "Configuration present. Disable to clear the session."
    }

    private func verify(_ url: URL, requirement: String) throws {
        var code: SecStaticCode?
        var rule: SecRequirement?
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(requirement as CFString, [], &rule) == errSecSuccess, let rule,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), rule) == errSecSuccess
        else { throw PilotError.invalidSignature }
    }

    func enable() async throws {
        guard worker == nil, try await managers().isEmpty, !files.fileExists(atPath: directory.path),
              let resources = Bundle.main.resourceURL else { throw PilotError.stale }
        let inventory = try JSONDecoder().decode(PilotInventory.self, from: Data(contentsOf: resources.appendingPathComponent("inventory.json")))
        guard inventory.team.range(of: "^[A-Z0-9]{10}$", options: .regularExpression) != nil else { throw PilotError.incomplete }
        try verify(Bundle.main.bundleURL, requirement: NativePolicy.signingRequirement(
            team: inventory.team, identifier: "ai.yourmood.moodring"))
        let gateway = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/savior-network")
        try verify(gateway, requirement: NativePolicy.signingRequirement(
            team: inventory.team, identifier: "ai.yourmood.moodring.gateway"))
        let extensionURL = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Library/SystemExtensions/\(providerID).systemextension")
        try verify(extensionURL, requirement: NativePolicy.signingRequirement(team: inventory.team, identifier: providerID))
        guard try inventory.matchesExecutables(gateway: gateway, proxy: extensionURL.appendingPathComponent("Contents/MacOS/savior-network-extension"))
        else { throw PilotError.invalidSignature }
        try files.createDirectory(at: directory.deletingLastPathComponent(), withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        let initialize = Process()
        initialize.executableURL = gateway
        initialize.arguments = ["init", directory.path]
        initialize.standardOutput = FileHandle.nullDevice
        try initialize.run()
        initialize.waitUntilExit()
        guard initialize.terminationStatus == 0 else { throw PilotError.incomplete }
        let pem = try String(contentsOf: directory.appendingPathComponent("ca.pem"), encoding: .utf8)
        guard let der = Data(base64Encoded: pem.components(separatedBy: .newlines).filter { !$0.hasPrefix("---") }.joined())
        else { throw PilotError.incomplete }

        let destination = NativeDestination(host: NativePolicy.pilotHost, port: 443, addresses: inventory.addresses)
        let policy = NativePolicy(version: 1, gateway_port: 8766, gateway_ca_der: der, team: inventory.team,
                                  max_flows: 8, destinations: [destination])
        try policy.validate()
        let id = UUID()
        let nonce = withUnsafeBytes(of: id.uuid) { Array($0) }
        let rustPolicy: [String: Any] = [
            "version": 1, "listen": "127.0.0.1:0", "native_listen": "127.0.0.1:8766",
            "timeout_ms": 30000, "max_body_bytes": 8388608, // 8 MiB
            "max_connections": 8, "destinations": [["host": destination.host, "port": 443,
                "submissions": [["path": "/v1/messages", "format": ["moodring_canary": nonce]]]]]
        ]
        let data = try JSONSerialization.data(withJSONObject: rustPolicy)
        try data.write(to: directory.appendingPathComponent("policy.json"))
        let child = Process()
        child.executableURL = gateway
        child.arguments = ["pilot", directory.path]
        child.environment = ["SAVIOR_MODEL_DIR": resources.appendingPathComponent("model").path, "SAVIOR_REPLACEMENT": "colleague", "LOG_LEVEL": "silent"]
        let input = Pipe(), ready = Pipe()
        child.standardInput = input
        child.standardOutput = ready
        child.standardError = FileHandle.nullDevice
        try child.run()
        // EOF on the private pipe also stops the gateway if the containing app exits abruptly.
        input.fileHandleForReading.closeFile()
        ready.fileHandleForWriting.closeFile()
        worker = child
        lifetime = input
        let timeout = DispatchWorkItem { if child.isRunning { child.terminate() } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 45, execute: timeout)
        let marker = await Task.detached { ready.fileHandleForReading.availableData }.value
        timeout.cancel()
        guard child.isRunning, marker == Data("ready\n".utf8) else { throw PilotError.incomplete }
        status = "Approve Moodring in System Settings to continue."
        try await systemExtension.submit(enable: true)
        let manager = NETransparentProxyManager()
        let tunnel = NETunnelProviderProtocol()
        tunnel.providerBundleIdentifier = providerID
        tunnel.providerConfiguration = ["policy_data": try JSONEncoder().encode(policy)]
        tunnel.serverAddress = "Moodring synthetic receiver"
        manager.protocolConfiguration = tunnel
        manager.localizedDescription = "Your Mood, Inc. · Moodring pilot"
        manager.isEnabled = true
        try await manager.saveToPreferences()
        try await manager.loadFromPreferences()
        try manager.connection.startVPNTunnel()
        caseID = id.uuidString.lowercased()
        status = "Route requested. Check status before submitting the case."
    }

    func stopWorker() {
        lifetime?.fileHandleForWriting.closeFile()
        lifetime = nil
        if let child = worker, child.isRunning { child.terminate(); child.waitUntilExit() }
        worker = nil
    }

    func disable() async throws {
        stopWorker()
        for manager in try await managers() {
            manager.connection.stopVPNTunnel()
            try await manager.removeFromPreferences()
        }
        if files.fileExists(atPath: directory.path) { try files.removeItem(at: directory) }
        caseID = ""
        status = "Routing removed. Confirm extension removal in System Settings."
        try await systemExtension.submit(enable: false)
        status = "Pilot disabled"
    }

    func perform(_ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await action() }
            catch {
                stopWorker()
                status = "Operation incomplete (\((error as NSError).domain) \((error as NSError).code)). Use Disable pilot to clear configuration."
            }
        }
    }
}

@main
private struct MoodringApp: App {
    @StateObject private var pilot = Pilot()
    var body: some Scene {
        Window("Moodring · Your Mood, Inc.", id: "pilot") {
            VStack(alignment: .leading, spacing: 14) {
                Text("Claude Code synthetic receiver pilot").font(.headline)
                Text("Enable routing for the pilot receiver, then use its HTTPS composer fixture.")
                Text(pilot.status)
                if !pilot.caseID.isEmpty { Text(pilot.caseID).textSelection(.enabled) }
                HStack {
                    Button("Enable pilot") { pilot.perform(pilot.enable) }.disabled(!pilot.caseID.isEmpty)
                    Button("Status") { pilot.perform(pilot.refresh) }
                    Button("Disable pilot") { pilot.perform(pilot.disable) }
                }.disabled(pilot.busy)
            }.padding(24)
        }
    }
}
