import SwiftUI

@main
struct SaviorSample: App {
    var body: some Scene {
        WindowGroup {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    Label("Savior", systemImage: "lock.shield.fill")
                        .font(.largeTitle.bold()).foregroundStyle(.teal)
                    Text("Offline privacy demo").font(.title2.bold())
                    Text("Bundled example with a marked word. No model or account required.")
                        .foregroundStyle(.secondary)
                    let rows = String(cString: savior_demo()).components(separatedBy: "\n")
                    ForEach(Array(["Sample prompt", "Marked word", "Filtered prompt"].enumerated()), id: \.offset) { index, title in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(title).font(.headline)
                            Text(rows[index]).font(.body)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding().background(.quaternary, in: RoundedRectangle(cornerRadius: 14))
                    }
                }.padding(24).frame(maxWidth: 580)
            }
            #if os(macOS)
            .frame(minWidth: 440, minHeight: 540)
            #endif
        }
    }
}
