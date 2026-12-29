import {TabManager} from '../main/tabs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { app, BaseWindow, BrowserWindow } from 'electron';
import { SitePermissions } from '../main/sitePermissions';
import { applyPermissionPolicy } from '../main/security';
app.setPath(
  'userData',
  fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-permissions-')),
);
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
async function main() {
  await app.whenReady();
  const server = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Camera fixture</title>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let prompts = 0;
  const sites = new SitePermissions(async (_origin, capabilities) => {
    prompts++;
    assert.ok(capabilities.every(cap=>['camera','microphone'].includes(cap)));
    return 'once';
  }, {mediaAccess:async()=>true});
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'site-permission-fixture',
    },
  });
  applyPermissionPolicy(window.webContents.session, sites);
  try {
    await window.loadURL(origin);
    window.showInactive();
    const camera = await window.webContents.executeJavaScript(
      `navigator.mediaDevices.getUserMedia({video:true}).then(stream=>{const count=stream.getVideoTracks().length;stream.getTracks().forEach(track=>track.stop());return count})`,
    );
    assert.equal(camera, 1);
    assert.equal(prompts, 1);
    assert.equal(sites.allowed(origin, 'camera'), false);
    console.log(
      'PASS camera fixture receives a stream after a user-only allow-once prompt',
    );
    assert.equal(sites.allowed(origin,'camera',window.webContents),true);
    const tracks=await window.webContents.executeJavaScript(`navigator.mediaDevices.getUserMedia({audio:true,video:true}).then(stream=>{const kinds=stream.getTracks().map(t=>t.kind).sort();stream.getTracks().forEach(t=>t.stop());return kinds})`);
    assert.deepEqual(tracks,['audio','video']);
    await window.loadURL(origin+'/reload');
    assert.equal(sites.allowed(origin,'camera',window.webContents),false);
    const privateSites=new SitePermissions(undefined,{persistent:false,mediaAccess:async()=>true});
    privateSites.set(origin,'camera','allow');privateSites.set(origin,'popups','block');
    assert.equal(new SitePermissions(undefined,{persistent:false}).decision(origin,'camera'),'ask');
    assert.equal(new SitePermissions().decision(origin,'popups'),'ask');
    privateSites.set(origin,'popups','ask');assert.equal(privateSites.decision(origin,'popups'),'ask');
    console.log('PASS combined camera/microphone streams, document-scoped temporary grants, and private permission isolation');
    const deny = new SitePermissions(async () => 'deny', {mediaAccess:async()=>true});
    assert.equal(
      await deny.request(window.webContents, origin, ['camera']),
      false,
    );
    let unexpected = 0;
    const restarted = new SitePermissions(async () => {
      unexpected++;
      return 'remember';
    }, {mediaAccess:async()=>true});
    assert.equal(
      await restarted.request(window.webContents, origin, ['camera']),
      false,
    );
    assert.equal(unexpected, 0);
    assert.equal(
      await restarted.request(window.webContents, 'https://different.example', [
        'microphone',
      ]),
      false,
    );
    restarted.revoke(origin);
    assert.equal(
      await restarted.request(window.webContents, origin, ['camera']),
      true,
    );
    assert.equal(unexpected, 1);
    console.log(
      'PASS remembered denial survives store reconstruction; cross-origin frames cannot borrow grants; Settings revocation restores the prompt',
    );
    const systemDenied=new SitePermissions(async()=> 'remember',{persistent:false,mediaAccess:async()=>false});
    assert.equal(await systemDenied.request(window.webContents,origin,['camera','microphone']),false,'system refusal overrides website allowance');
    let answerPrompt: ((value:'remember')=>void)|undefined;
    const pendingSites=new SitePermissions(()=>new Promise(resolve=>{answerPrompt=resolve}),{persistent:false,mediaAccess:async()=>true});
    const pendingRequest=pendingSites.request(window.webContents,origin,['camera']);
    await window.loadURL(origin+'/changed');answerPrompt!('remember');
    assert.equal(await pendingRequest,false);assert.equal(pendingSites.list().length,0,'navigation invalidates unanswered prompts');
    assert.throws(()=>pendingSites.set('file:///tmp','camera','allow'));
    const pendingSystem = new Map<string,(allowed:boolean)=>void>();
    const concurrentSites = new SitePermissions(undefined,{persistent:false,mediaAccess:devices=>new Promise(resolve=>pendingSystem.set(devices.join(','),resolve))});
    concurrentSites.set(origin,'camera','allow');concurrentSites.set(origin,'microphone','allow');
    const cameraPending=concurrentSites.request(window.webContents,origin,['camera']);
    const micPending=concurrentSites.request(window.webContents,origin,['microphone']);
    assert.equal(pendingSystem.size,2,'distinct allowed devices both reach OS approval');
    pendingSystem.get('camera')!(true);pendingSystem.get('microphone')!(true);
    assert.deepEqual(await Promise.all([cameraPending,micPending]),[true,true]);
    console.log('PASS OS refusal, stale navigation prompts, and permission origin validation');
    let locationPrompts=0;
    const locationSites=new SitePermissions(async(_origin,capabilities)=>{locationPrompts++;assert.deepEqual(capabilities,['location']);return 'once';},{persistent:false});
    applyPermissionPolicy(window.webContents.session,locationSites);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setGeolocationOverride',{latitude:30,longitude:-97,accuracy:100});
    const locate=()=>window.webContents.executeJavaScript(`new Promise(resolve=>navigator.geolocation.getCurrentPosition(p=>resolve({latitude:p.coords.latitude,longitude:p.coords.longitude}),e=>resolve({code:e.code}),{timeout:2000}))`);
    assert.deepEqual(await locate(),{latitude:30,longitude:-97});
    assert.equal(locationPrompts,1,'a real page request prompts before receiving fixture coordinates');
    assert.equal(locationSites.allowed(origin,'location',window.webContents),true);
    assert.equal(await window.webContents.executeJavaScript(`navigator.permissions.query({name:'geolocation'}).then(p=>p.state)`),'granted');
    await window.loadURL(origin+'/location-reload');
    assert.equal(locationSites.allowed(origin,'location',window.webContents),false);
    locationSites.set(origin,'location','block');
    await window.loadURL(origin+'/location-blocked');
    assert.deepEqual(await locate(),{code:1});
    assert.equal(locationPrompts,1,'blocked location never prompts or returns coordinates');
    locationSites.set(origin,'location','allow');
    await window.loadURL(origin+'/location-allowed');
    assert.equal(await window.webContents.executeJavaScript(`navigator.permissions.query({name:'geolocation'}).then(p=>p.state)`),'granted');
    assert.deepEqual(await locate(),{latitude:30,longitude:-97});
    assert.equal(locationPrompts,1,'explicit allowance unblocks sites that check permission first');
    locationSites.revoke(origin);await window.loadURL(origin+'/location-reset');
    assert.deepEqual(await locate(),{latitude:30,longitude:-97});assert.equal(locationPrompts,2);
    assert.equal(await locationSites.request(window.webContents,'https://other.example',['location']),false);
    const locationPrivate=new SitePermissions(undefined,{persistent:false});locationPrivate.set(origin,'location','allow');
    assert.equal(new SitePermissions(undefined,{persistent:false}).decision(origin,'location'),'ask');
    console.log('PASS real Geolocation API allow-once, explicit Allow, Block, reset, navigation expiry and private isolation with synthetic coordinates');
    window.webContents.debugger.detach();
    let checkPermission!:NonNullable<Parameters<Electron.Session['setPermissionCheckHandler']>[0]>;
    let requestPermission!:NonNullable<Parameters<Electron.Session['setPermissionRequestHandler']>[0]>;
    applyPermissionPolicy({setPermissionCheckHandler:(fn:typeof checkPermission)=>checkPermission=fn,setPermissionRequestHandler:(fn:typeof requestPermission)=>requestPermission=fn,setDevicePermissionHandler:()=>{},setBluetoothPairingHandler:()=>{}} as unknown as Electron.Session,locationSites);
    locationSites.set(origin,'location','allow');
    assert.equal(checkPermission(window.webContents,'geolocation-approximate',origin+'/',{} as never),true);
    assert.equal(await new Promise(resolve=>requestPermission(window.webContents,'geolocation-approximate',resolve,{requestingUrl:origin,isMainFrame:true} as never)),true);
    assert.equal(checkPermission(window.webContents,'geolocation', 'https://other.example/',{} as never),false);
    locationSites.set(origin,'location','block');
    assert.equal(checkPermission(window.webContents,'geolocation-approximate',origin+'/',{} as never),false);
    assert.equal(await new Promise(resolve=>requestPermission(window.webContents,'geolocation-approximate',resolve,{requestingUrl:origin,isMainFrame:true} as never)),false);
    console.log('PASS approximate location follows the same origin-scoped Allow/Block policy');

    const host=new BaseWindow({show:false,width:900,height:600});
    let blockPopups=true;
    const popupSites=new SitePermissions(undefined,{persistent:false});
    const tabs=new TabManager({window:host,partition:'popup-fixture',homepage:'about:blank',sitePermissions:popupSites,privacySettings:()=>({blockPopups,blockAds:false,trackingProtectionExceptions:[],blockFingerprinting:false,hideCookieNotices:false}),onFindResult:()=>{}});
    const waitFor=async(check:()=>boolean)=>{const end=Date.now()+5000;while(!check()){if(Date.now()>end)throw Error('Popup test timeout');await new Promise(r=>setTimeout(r,20));}};
    try {
      const opener=tabs.create(origin);await waitFor(()=>!opener.wc.isLoading());
      const open=()=>opener.wc.executeJavaScript("window.open('/child','_blank');void 0");
      await open();assert.equal(tabs.all.length,1);assert.equal(opener.blockedPopups,1);
      popupSites.set(origin,'popups','allow');await open();await waitFor(()=>tabs.all.length===2&&!tabs.active!.wc.isLoading());
      assert.equal(await tabs.active!.wc.executeJavaScript('!!window.opener'),true);
      tabs.close(tabs.active!.id);tabs.activate(opener.id);
      popupSites.set(origin,'popups','block');blockPopups=false;await open();assert.equal(tabs.all.length,1);
      popupSites.set(origin,'popups','ask');await open();await waitFor(()=>tabs.all.length===2);tabs.close(tabs.active!.id);tabs.activate(opener.id);
      blockPopups=true;
      opener.wc.emit('before-input-event',{}, {type:'keyDown',key:'Enter'});
      await open();
      await waitFor(()=>tabs.all.length===2);await open();assert.equal(tabs.all.length,2,'one gesture cannot open a popup flood');
      opener.wc.emit('before-mouse-event',{}, {type:'mouseDown'});await open();await waitFor(()=>tabs.all.length===3);
      opener.wc.emit('before-mouse-event',{}, {type:'mouseUp'});await open();assert.equal(tabs.all.length,3,'mouse-up must not rearm a gesture consumed on mouse-down');
      tabs.close(tabs.active!.id);tabs.activate(opener.id);
      popupSites.set('https://different.example','popups','allow');await open();assert.equal(tabs.all.length,2);
      const blank=tabs.create('about:blank');await waitFor(()=>!blank.wc.isLoading());
      const beforeBlank=tabs.all.length;await blank.wc.executeJavaScript("window.open('about:blank');void 0");
      assert.equal(tabs.all.length,beforeBlank,'opaque origins must also respect the browser popup default');
      tabs.activate(opener.id);tabs.setBounds({x:0,y:0,width:900,height:600});host.show();host.focus();opener.wc.focus();
      await waitFor(()=>host.isVisible()&&opener.wc.isFocused());
      await opener.wc.executeJavaScript(`document.body.innerHTML='<button id="touch" style="position:absolute;left:10px;top:10px;width:150px;height:80px">Sign in</button>';document.querySelector('#touch').addEventListener('touchend',event=>{event.preventDefault();window.open('/touch-child','_blank');window.open('/touch-flood','_blank')},{passive:false});void 0`);
      opener.wc.debugger.attach('1.3');
      await opener.wc.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      await opener.wc.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const touchEvents:string[]=[];
      opener.wc.on('input-event',(_event,input)=>touchEvents.push(input.type));
      const beforeTouch=tabs.all.length;
      await opener.wc.debugger.sendCommand('Input.synthesizeTapGesture',{x:60,y:40,gestureSourceType:'touch'});
      try { await waitFor(()=>tabs.all.length===beforeTouch+1); }
      catch (error) { throw Error(`Touch popup failed: events=${touchEvents.join(',')}; blocked=${opener.blockedPopups}; tabs=${tabs.all.length}/${beforeTouch+1}`,{cause:error}); }
      await new Promise(resolve=>setTimeout(resolve,100));
      assert.equal(tabs.all.length,beforeTouch+1,'one touch tap allows one popup, not a flood');
      opener.wc.debugger.detach();
      console.log('PASS Chromium touch tap opens a sign-in popup while blocking the second window');
      console.log('PASS popup default blocking, counts, site allow/block/reset, browser default, one-window gesture and preserved opener');
    }finally{tabs.destroyAll();host.destroy();}
  } finally {
    window.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
main().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
