// SPDX-License-Identifier: AGPL-3.0-or-later
namespace CO.Core.Browser;
// Transport-neutral tab contract: existing isolated-world policy also applies to embedded Chromium.
public interface IAgentTab {
 string Key {get;}
 Task<T> WithSessionAsync<T>(Func<CdpSession,Task<T>> action,CancellationToken ct);
 Task CloseAsync(CancellationToken ct);
 Task GuardPopupsInSessionAsync(Action<string> onBlocked,Func<string,bool> ownsFrame,CancellationToken ct,Action<bool>? onOpened=null);
}
