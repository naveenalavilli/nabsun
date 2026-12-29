const {app, BrowserWindow} = require('electron');
const {build} = require('esbuild');
(async () => {
  const bundle = await build({entryPoints:['src/renderer/shell/voice.ts'],bundle:true,write:false,format:'iife',globalName:'Voice',platform:'browser'});
  await app.whenReady();
  const win = new BrowserWindow({show:false,webPreferences:{sandbox:true,backgroundThrottling:false}});
  try {
    await win.loadURL('data:text/html,<main></main>');
    const result = await win.webContents.executeJavaScript(`(async () => {
      ${bundle.outputFiles[0].text}
      document.body.innerHTML='<section id="view-chat" class="active"><textarea></textarea><button id="voice-toggle" hidden disabled></button><div id="voice-controls" hidden><button id="voice-close"></button><label><select id="voice-language"></select></label><p id="voice-status"></p></div></section>';
      const check=(ok,message)=>{if(!ok)throw Error(message)};
      let sequence=0;Object.defineProperty(crypto,'randomUUID',{value:()=> 'voice-fixture-'+(++sequence)});
      const tick=()=>new Promise(r=>setTimeout(r,0));
      let discover,startResolve,receive,starts=[],stops=[],captures=[],submissions=[];
      const availability={available:true,languages:[{code:'en',name:'English'}],help:'Local Whisper'};
      window.nabsun={voice:{availability:()=>new Promise(r=>discover=r),start:(...args)=>{starts.push(args);return new Promise(r=>startResolve=r)},recordingStarted:async()=>true,stop:id=>stops.push(id),transcribe:async(id,pcm)=>submissions.push({id,size:pcm.length}),onEvent:fn=>receive=fn}};
      const prompt=document.querySelector('textarea'), mic=document.querySelector('#voice-toggle'), panel=document.querySelector('#voice-controls'), close=document.querySelector('#voice-close'), status=document.querySelector('#voice-status');
      let captureResolve;
      const makeCapture=()=>{const capture={start:()=>new Promise(r=>captureResolve=r),finish:()=>{capture.cancel();return new Int16Array(16000)},cancel:()=>{capture.cancelled=true}};captures.push(capture);return capture};
      const voice=new Voice.VoiceInput(prompt,()=> 'chat-a',makeCapture);
      check(!mic.hidden&&!mic.disabled,'existing hidden control must be restored');
      mic.click();close.click();discover(availability);await tick();check(starts.length===0&&panel.hidden,'late discovery cannot start capture');
      window.nabsun.voice.availability=async()=>availability;
      mic.click();await tick();close.click();startResolve(true);await tick();check(captures.length===0,'late consent cannot capture');
      mic.click();await tick();startResolve(true);await tick();close.click();captureResolve();await tick();check(captures.at(-1).cancelled,'late microphone result is discarded');
      mic.click();await tick();startResolve(true);await tick();captureResolve();await tick();
      prompt.value='Existing draft';mic.click();await tick();check(submissions.length===1&&captures.at(-1).cancelled,'finish closes microphone and submits bounded PCM');
      check(!panel.hidden&&status.textContent.includes('Transcribing'),'processing is visible');
      const id=starts.at(-1)[1];receive({sessionId:'other-chat',requestId:id,type:'text',text:'wrong'});check(prompt.value==='Existing draft','wrong chat ignored');
      receive({sessionId:'chat-a',requestId:id,type:'text',text:'Hello world'});
      receive({sessionId:'chat-a',requestId:id,type:'ended'});check(prompt.value==='Existing draft Hello world','text appends only to draft');close.click();
      receive({sessionId:'chat-a',requestId:id,type:'text',text:'late'});check(prompt.value==='Existing draft Hello world','late words ignored');
      mic.click();await tick();startResolve(true);await tick();captureResolve();await tick();
      receive({sessionId:'chat-a',requestId:starts.at(-1)[1],type:'error',text:'No speech was detected.'});receive({sessionId:'chat-a',requestId:starts.at(-1)[1],type:'ended'});
      check(status.textContent==='No speech was detected.','ended must preserve actionable error');close.click();
      mic.click();await tick();startResolve(true);await tick();captureResolve();await tick();
      close.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));check(panel.hidden&&captures.at(-1).cancelled,'Escape cancels recording');
      mic.click();await tick();startResolve(true);await tick();captureResolve();await tick();
      document.querySelector('#view-chat').classList.remove('active');await tick();check(panel.hidden&&captures.at(-1).cancelled,'leaving chat releases microphone');
      document.querySelector('#view-chat').classList.add('active');await tick();
      let readyResolve;
      window.nabsun.voice.recordingStarted=()=>new Promise(r=>readyResolve=r);
      mic.click();await tick();startResolve(true);await tick();captureResolve();await tick();
      const oldReady=readyResolve;close.click();
      window.nabsun.voice.recordingStarted=async()=>true;
      mic.click();await tick();startResolve(true);await tick();captureResolve();await tick();
      oldReady(false);await tick();check(!panel.hidden&&!captures.at(-1).cancelled,'late capture acknowledgment cannot cancel a new recording');close.click();
      window.nabsun.voice.start=async()=>{throw Error('Microphone unavailable')};mic.click();await tick();check(status.textContent.includes('Microphone unavailable'),'startup error readable');close.click();
      availability.available=false;mic.click();await tick();check(!panel.hidden,'missing payload guidance opens');voice.stop();check(panel.hidden,'unavailable dictation can close');
      return 'PASS restored microphone, startup races, recording/finish, draft-only transcript, chat isolation, cancellation, errors, and missing payload';
    })()`);
    console.log(result);
  } finally {win.destroy();app.quit()}
})().catch(error=>{console.error(error);app.exit(1)});
