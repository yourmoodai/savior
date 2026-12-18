#include <windows.h>
#include <string>
#include "demo.h"

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    // The fixture ABI contains only ASCII. Display no user-supplied content.
    std::string result(savior_demo());
    auto first = result.find('\n');
    auto last = result.rfind('\n');
    if (first == std::string::npos || first == last) return 1;
    std::string summary = "Sample prompt\n" + result.substr(0, first)
        + "\n\nMarked word\n" + result.substr(first + 1, last - first - 1)
        + "\n\nFiltered prompt\n" + result.substr(last + 1);
    return MessageBoxA(nullptr, summary.c_str(), "Savior | Offline privacy demo",
                       MB_OK | MB_ICONINFORMATION) ? 0 : 1;
}
