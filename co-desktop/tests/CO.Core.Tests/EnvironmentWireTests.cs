// SPDX-License-Identifier: AGPL-3.0-or-later
using System.Text.Json;
using CO.Core.Protocol;
namespace CO.Core.Tests;
public class EnvironmentWireTests {
 [Theory][InlineData("", "")][InlineData("chat-one", "")][InlineData("chat-one", "alice")]
 public void BridgeAndDeviceAgree(string chat,string env) {
   var c=new ToolCall{CallId="c",RunId="r",TaskId="t",DeviceId="d",Tool="web_read",ChatId=chat,EnvironmentId=env,IssuedUtc="now"};
   var d=JsonSerializer.Deserialize<Dictionary<string,JsonElement>>(Wire.Serialize(c))!;
   var wire=d.ToDictionary(x=>x.Key,x=>x.Value.ValueKind==JsonValueKind.String?(object)x.Value.GetString()!:x.Value.ValueKind==JsonValueKind.True?(object)true:false);
   Assert.Equal(c.SigningPayload(),AiWorkbenchBridge.DeviceWire.CallPayload(wire));
   var signed=c.SigningPayload();c.EnvironmentId="other";Assert.NotEqual(signed,c.SigningPayload());
 }
}
