#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

static SHORT keys[256];
static int downs, ups;
static SHORT TestKeyState(int key) { return keys[key]; }
static int TestPrint(const char* format, ...) {
    if (strcmp(format, "KEY_DOWN\n") == 0) downs++;
    if (strcmp(format, "KEY_UP\n") == 0) ups++;
    return 0;
}
static LRESULT TestNextHook(HHOOK hook, int code, WPARAM message, LPARAM data) {
    (void)hook; (void)code; (void)message; (void)data;
    return 0;
}

// Exercise the production callback without installing a hook or sending input.
#define GetAsyncKeyState TestKeyState
#define CallNextHookEx TestNextHook
#define printf TestPrint
#define main ListenerMain
#include "../../resources/windows-key-listener.c"
#undef main
#undef printf
#undef CallNextHookEx
#undef GetAsyncKeyState

static int failures;
static void Check(const char* name, int wantDown, int wantUp) {
    if (downs != wantDown || ups != wantUp) {
        fprintf(stderr, "%s: expected %d/%d down/up, got %d/%d\n", name, wantDown, wantUp, downs, ups);
        failures++;
    }
}
static void Reset(const char* binding) {
    memset(keys, 0, sizeof(keys));
    downs = ups = 0;
    g_isKeyDown = g_ctrlDown = g_altDown = g_shiftDown = FALSE;
    g_leftWinDown = g_rightWinDown = g_altGrCtrlDown = FALSE;
    g_targetVk = ParseCompoundHotkey(binding);
    g_useModifiersOnly = g_targetVk == 0;
}
static void Key(DWORD vk, BOOL down, ULONG_PTR marker, DWORD flags, DWORD scan) {
    KBDLLHOOKSTRUCT event = {0};
    event.vkCode = vk;
    event.scanCode = scan;
    event.flags = flags;
    event.dwExtraInfo = marker;
    LowLevelKeyboardProc(HC_ACTION, down ? WM_KEYDOWN : WM_KEYUP, (LPARAM)&event);
    // Win32 updates asynchronous state after the low-level callback.
    keys[vk] = down ? (SHORT)0x8000 : 0;
    keys[VK_CONTROL] = keys[VK_LCONTROL] | keys[VK_RCONTROL];
    keys[VK_SHIFT] = keys[VK_LSHIFT] | keys[VK_RSHIFT];
    keys[VK_MENU] = keys[VK_LMENU] | keys[VK_RMENU];
}
static void Physical(DWORD vk, BOOL down) { Key(vk, down, 0, 0, 0); }
static void Delivery(DWORD vk, BOOL down) { Key(vk, down, 0x4F575350, LLKHF_INJECTED, 0); }
static void Paste(void) {
    Delivery(VK_LCONTROL, TRUE);
    Delivery('V', TRUE);
    Delivery('V', FALSE);
    Delivery(VK_LCONTROL, FALSE);
}

int main(void) {
    Reset("Control");
    Physical(VK_LCONTROL, TRUE);
    Physical(VK_LCONTROL, TRUE);
    Physical(VK_LCONTROL, FALSE);
    Physical(VK_LCONTROL, TRUE);
    Physical(VK_LCONTROL, FALSE);
    Check("two deliberate presses", 2, 2);
    Paste();
    Check("paste after stop must not start another dictation", 2, 2);
    Physical(VK_LCONTROL, TRUE);
    Physical(VK_LCONTROL, FALSE);
    Check("next deliberate press still works", 3, 3);

    Reset("RightControl");
    Physical(VK_RCONTROL, TRUE);
    Delivery(VK_RCONTROL, FALSE);
    Paste();
    Delivery(VK_RCONTROL, TRUE);
    Check("delivery must not release or re-arm held right Control", 1, 0);
    Physical(VK_RCONTROL, FALSE);
    Check("physical release ends the held press", 1, 1);

    Reset("Control");
    Key(VK_LCONTROL, TRUE, 0x1234, LLKHF_INJECTED, 0);
    Key(VK_LCONTROL, FALSE, 0x1234, LLKHF_INJECTED, 0);
    Check("other software's remapped Control remains usable", 1, 1);

    Reset("Control+Alt");
    Key(VK_LCONTROL, TRUE, 0, 0, 0x200);
    Physical(VK_RMENU, TRUE);
    Check("AltGr does not activate Control+Alt", 0, 0);
    Physical(VK_RMENU, FALSE);
    Key(VK_LCONTROL, FALSE, 0, 0, 0x200);

    if (!failures) puts("PASS: native Control delivery provenance and physical activation");
    return failures ? 1 : 0;
}
