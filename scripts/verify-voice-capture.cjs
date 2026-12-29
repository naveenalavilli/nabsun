const { app, BrowserWindow } = require('electron');
const { build } = require('esbuild');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Test-only: let the audio utility read our public speech fixture.
app.commandLine.appendSwitch('disable-features', 'AudioServiceSandbox');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-file-for-fake-audio-capture', path.resolve('scripts/fixtures/voice/jfk.wav'));
(async () => {
  const capture = await build({entryPoints:['src/renderer/shell/voice-capture.ts'],bundle:true,write:false,format:'iife',globalName:'Capture',platform:'browser'});
  const guard = await build({entryPoints:['src/main/voicePermissions.ts'],bundle:true,write:false,format:'cjs',platform:'node',external:['electron']});
  const guardModule={exports:{}};new Function('require','module','exports',guard.outputFiles[0].text)(require,guardModule,guardModule.exports);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nabsun-voice-capture-'));
  const ui=path.join(dir,'index.html');fs.writeFileSync(ui,`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'self'"><body>Voice regression</body>`);
  fs.copyFileSync('src/renderer/shell/voice-worklet.js',path.join(dir,'voice-worklet.js'));
  await app.whenReady();
  const win=new BrowserWindow({show:false,webPreferences:{partition:'voice-capture-regression',sandbox:true,backgroundThrottling:false}});
  let granted=false;
  guardModule.exports.installVoicePermissions(win.webContents,{canCapture:id=>granted&&id===win.webContents.id,stop:()=>{granted=false}},ui);
  try {
    await win.loadFile(ui);
    assert.equal(await win.webContents.executeJavaScript(`navigator.mediaDevices.getUserMedia({audio:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return 'allowed'},()=> 'denied')`),'denied');
    assert.equal(await win.webContents.executeJavaScript(`navigator.permissions.query({name:'clipboard-write'}).then(p=>p.state)`),'granted','trusted panel clipboard writes remain allowed without a microphone lease');
    granted=true;
    assert.equal(await win.webContents.executeJavaScript(`navigator.mediaDevices.getUserMedia({video:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return 'allowed'},()=> 'denied')`),'denied');
    await win.webContents.executeJavaScript(capture.outputFiles[0].text);
    const result=await win.webContents.executeJavaScript(`(async()=>{
      const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);let tracks=[];
      navigator.mediaDevices.getUserMedia=async options=>{const stream=await original(options);tracks=stream.getTracks();return stream};
      let maxLevel=0;const capture=new Capture.VoiceCapture();await capture.start(()=>{},level=>{maxLevel=Math.max(maxLevel,level)});
      await new Promise(r=>setTimeout(r,1200));const pcm=capture.finish();
      return {maxLevel,length:pcm.length,nonzero:pcm.some(x=>Math.abs(x)>100),stopped:tracks.every(t=>t.readyState==='ended')};
    })()`);
    assert.ok(result.length>8000&&result.length<=32000,JSON.stringify(result));assert.ok(result.nonzero,'real worklet receives fake microphone audio');assert.ok(result.maxLevel>0&&result.maxLevel<=1,'waveform level comes from real microphone samples');assert.ok(result.stopped,'Finish must stop every microphone track');
    granted=false;
    assert.equal(await win.webContents.executeJavaScript(`navigator.mediaDevices.getUserMedia({audio:true}).then(s=>{s.getTracks().forEach(t=>t.stop());return 'allowed'},()=> 'denied')`),'denied');
    console.log('PASS native microphone permission lease, camera denial, real AudioWorklet PCM capture and permission revocation (synthetic microphone)');
  } finally {win.destroy();fs.rmSync(dir,{recursive:true,force:true});app.quit()}
})().catch(error=>{console.error(error);app.exit(1)});
