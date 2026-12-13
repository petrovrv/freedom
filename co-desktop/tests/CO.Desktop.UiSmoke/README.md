# Native settings smoke

Run on Windows: `dotnet run --project co-desktop/tests/CO.Desktop.UiSmoke -c Release -p:AiwbBuildRoot=<unique-build-directory>/`.

The harness links the production DeviceWindow and substitutes only its decorative icon. It creates offscreen synthetic
windows without sign-in, user profiles, service startup or network calls. It checks all settings routes, the three
recovery tabs, missing/owner-only routes, close/reopen with unsaved input, and closing all owned settings windows.
