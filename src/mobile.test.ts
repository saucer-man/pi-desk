import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";

test("QR Secret is single-use and distinct from the relay Key; old grants cannot gain full access",async t=>{
  process.env.PI_DESK_DIR=await mkdtemp(join(tmpdir(),"pi-desk-pair-"));
  const {Mobile}=await import("./mobile.ts");
  const desk=createServer(),mobile=new Mobile(desk);
  assert.equal(mobile.status().enabled,false);
  assert.equal(mobile.status().address,"");
  await assert.rejects(mobile.update({op:"save",enabled:true,address:"https://example.org",minutes:10}),/Key/);
  await assert.rejects(mobile.update({op:"generate"}),/建立连接/);
  const config=mobile["config"],end=Date.now()+60000;
  config.enabled=true;config.key="relay";
  config.invite={secret:"single",expires:end};
  assert.equal(mobile.login("relay","phone","cookie"),undefined);
  assert.equal(mobile.login("single","","")?.expires,end);
  assert.equal(mobile.login("single","phone","cookie")?.expires,end);
  assert.equal(mobile.login("single","phone","replay"),undefined);
  const request=new IncomingMessage(new Socket());
  assert.equal(mobile.authenticate(request,"single"),false);
  assert.equal(mobile.authenticate(request,"cookie"),true);
  t.mock.method(Date,"now",()=>end);
  assert.equal(mobile.authenticate(request,"cookie"),false);
  config.invite={secret:"expired",expires:end};
  assert.equal(mobile.login("expired","phone","test"),undefined);
  config.invite={secret:"permanent",expires:0};
  assert.ok(mobile.login("permanent","phone","long"));
  const restored=new Mobile(desk);
  assert.equal(restored.status().devices.length,1);
  const stream=new IncomingMessage(new Socket());
  assert.ok(restored.authenticate(stream,"long"));
  await restored.update({op:"remove",id:restored.status().devices[0].id});
  assert.equal(stream.socket.destroyed,true);
  assert.equal(restored.authenticate(stream,"long"),false);
  mobile.close();restored.close();
  await writeFile(join(process.env.PI_DESK_DIR,"mobile.json"),JSON.stringify({
    ...config,invite:{key:"old",expires:0},devices:[{id:"old",chat:true,expires:0}],
  }));
  const migrated=new Mobile(desk);
  assert.equal(migrated.status().devices.length,0);
  assert.equal(migrated.login("old","phone","test"),undefined);
});
