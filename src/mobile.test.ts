import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { once } from "node:events";
import { WebSocketServer } from "ws";

process.env.PI_DESK_DIR=await mkdtemp(join(tmpdir(),"pi-desk-pair-"));
const {Mobile}=await import("./mobile.ts");
test.beforeEach(()=>rm(join(process.env.PI_DESK_DIR!,"mobile.json"),{force:true}));

test("QR Secret is single-use and distinct from the relay Key; old grants cannot gain full access",async t=>{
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

test("last seen survives restart and only advances for authenticated devices",async t=>{
  const desk=createServer(),mobile=new Mobile(desk),now=Date.now(),expires=now+60000;
  t.mock.method(Date,"now",()=>now);
  Object.assign(mobile["config"],{enabled:true,invite:{secret:"invite",expires}});
  mobile.login("invite","Android","cookie");
  assert.equal(mobile.status().devices[0].lastSeen,now);
  delete mobile["config"].devices[0].lastSeen;
  const request=new IncomingMessage(new Socket());
  assert.equal(mobile.authenticate(request,"wrong"),false);
  assert.equal(mobile.status().devices[0].lastSeen,undefined);
  t.mock.method(Date,"now",()=>now+10000);
  assert.ok(mobile.authenticate(request,"cookie"));
  mobile.close();
  const device=new Mobile(desk).status().devices[0];
  assert.equal(device.lastSeen,now+10000);
  assert.equal(device.expires,expires);
  assert.equal(device.online,false);
});

test("relay verification records real events and checks the live connection without replacing it",{timeout:5000},async t=>{
  const relay=new WebSocketServer({host:"127.0.0.1",port:0}),mobile=new Mobile(createServer());
  t.after(()=>{mobile.close();relay.close();});
  await once(relay,"listening");
  const key="local-test-key-for-verification",address="http://127.0.0.1:"+(relay.address() as {port:number}).port;
  const save={op:"save",enabled:true,address,minutes:10};
  await mobile.update({...save,key});
  assert.equal(mobile.status().verifying,true);
  const ws=mobile["socket"]!;
  await once(ws,"open");
  assert.equal(mobile.status(true).key,key);
  assert.ok(!JSON.stringify(mobile.status()).includes(key));
  assert.equal(mobile.status().log.at(-1)?.message,"中继连接成功");
  await mobile.update(save);
  assert.equal(mobile.status().verifying,true);
  await once(ws,"pong");
  assert.equal(mobile["socket"],ws);
  assert.equal(mobile.status().verifying,false);
  assert.match(mobile.status().log.at(-1)!.message,/验证成功/);
  await mobile.update({op:"disable"});
  assert.deepEqual(mobile.status().log,[]);
});
