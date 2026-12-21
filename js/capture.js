/* =====================================================
   HDMI View - Capture Controller v1.4
   v1.4: 解像度/fpsをexactで試し、ダメなら段階的に緩める
         初回Connect時の権限取得を先に行いdeviceId空を回避
===================================================== */

const Capture = { stream:null, devices:[], selectedDevice:null };
const cameraSelect = document.getElementById("cameraSelect");
const qualitySelect = document.getElementById("qualitySelect");

/* ===== On-screen Debug Panel ===== */
const DebugPanel = { el:null, logEl:null, visible:false };

function createDebugPanel(){
    const panel = document.createElement("div");
    panel.id = "debug-panel";
    panel.style.cssText = `position:fixed;left:0;right:0;bottom:0;max-height:40vh;overflow-y:auto;background:rgba(0,0,0,0.85);color:#0f0;font-family:monospace;font-size:11px;line-height:1.4;padding:8px;padding-bottom:24px;z-index:99999;white-space:pre-wrap;word-break:break-all;box-sizing:border-box;display:none;`;

    const btnCss = (right)=>`position:fixed;right:${right}px;bottom:8px;z-index:100000;background:#333;color:#fff;border:1px solid #666;border-radius:6px;padding:6px 10px;font-size:12px;opacity:0.8;`;

    const toggleBtn = document.createElement("button");
    toggleBtn.textContent = "Log";
    toggleBtn.style.cssText = btnCss(8);
    toggleBtn.addEventListener("click", ()=>{
        DebugPanel.visible = !DebugPanel.visible;
        panel.style.display = DebugPanel.visible ? "block" : "none";
    });

    const clearBtn = document.createElement("button");
    clearBtn.textContent = "Clear";
    clearBtn.style.cssText = btnCss(64);
    clearBtn.addEventListener("click", ()=>{ panel.textContent = ""; });

    document.body.appendChild(panel);
    document.body.appendChild(toggleBtn);
    document.body.appendChild(clearBtn);
    DebugPanel.el = panel;
}

function appendDebugLine(level, args){
    if(!DebugPanel.el) return;
    const time = new Date().toLocaleTimeString();
    let text;
    try{
        text = args.map(a => typeof a === "object" ? JSON.stringify(a, null, 2) : String(a)).join(" ");
    }catch(e){
        text = "[unserializable log]";
    }
    const color = level === "error" ? "#f55" : level === "warn" ? "#fd5" : "#0f0";
    const line = document.createElement("div");
    line.style.color = color;
    line.textContent = `[${time}] ${text}`;
    DebugPanel.el.appendChild(line);
    DebugPanel.el.scrollTop = DebugPanel.el.scrollHeight;
}

function hookConsole(){
    const original = { log:console.log, warn:console.warn, error:console.error };
    ["log","warn","error"].forEach(level=>{
        console[level] = (...args)=>{
            original[level](...args);
            appendDebugLine(level, args);
        };
    });
    window.addEventListener("error", (e)=>{
        appendDebugLine("error", [`Uncaught: ${e.message}`, `(${e.filename}:${e.lineno})`]);
    });
    window.addEventListener("unhandledrejection", (e)=>{
        appendDebugLine("error", ["Unhandled rejection:", e.reason]);
    });
}

window.addEventListener("load", ()=>{
    createDebugPanel();
    hookConsole();
    console.log("Debug panel ready");
});

/* ===== Realtime FPS Monitor ===== */
const FpsMonitor = { active:false, count:0, lastReportTime:0, badgeEl:null };

function createFpsBadge(){
    const badge = document.createElement("div");
    badge.id = "fps-badge";
    badge.style.cssText = `position:fixed;left:8px;top:8px;z-index:100000;background:rgba(0,0,0,0.7);color:#0f0;font-family:monospace;font-size:13px;padding:4px 8px;border-radius:6px;pointer-events:none;`;
    badge.textContent = "-- fps";
    document.body.appendChild(badge);
    FpsMonitor.badgeEl = badge;
}

function startFpsMonitor(video){
    if(!video.requestVideoFrameCallback){
        console.warn("requestVideoFrameCallback is not supported. Realtime FPS unavailable.");
        return;
    }
    if(!FpsMonitor.badgeEl) createFpsBadge();
    FpsMonitor.active = true;
    FpsMonitor.count = 0;
    FpsMonitor.lastReportTime = performance.now();

    function onFrame(now){
        if(!FpsMonitor.active) return;
        FpsMonitor.count++;
        const elapsed = now - FpsMonitor.lastReportTime;
        if(elapsed >= 1000){
            const fps = (FpsMonitor.count / (elapsed/1000)).toFixed(1);
            if(FpsMonitor.badgeEl) FpsMonitor.badgeEl.textContent = `${fps} fps (real)`;
            console.log(`Realtime FPS: ${fps}`);
            FpsMonitor.count = 0;
            FpsMonitor.lastReportTime = now;
        }
        video.requestVideoFrameCallback(onFrame);
    }
    video.requestVideoFrameCallback(onFrame);
}

function stopFpsMonitor(){
    FpsMonitor.active = false;
    if(FpsMonitor.badgeEl) FpsMonitor.badgeEl.textContent = "-- fps";
}

/* ===== Screenshot (無音・canvas直接保存) ===== */
function saveBlob(blob, filename){
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function stamp(){
    return new Date().toISOString().replace(/[:.]/g,"-");
}

function takeScreenshot(){
    const video = document.getElementById("video");
    if(!video || !video.videoWidth){
        showToast("No video to capture");
        return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob)=>{
        if(!blob){ showToast("Screenshot failed"); return; }
        saveBlob(blob, `hdmiview-${stamp()}.png`);
        showToast("Screenshot saved");
    }, "image/png");
}

/* ===== In-app Recording ===== */
const Recorder = { active:false, recorder:null, chunks:[], startTime:0, timerInterval:null };
const RecordButton = { el:null };

function pickRecorderMimeType(){
    const candidates = ["video/mp4","video/webm;codecs=vp9","video/webm;codecs=vp8","video/webm"];
    for(const type of candidates){
        if(window.MediaRecorder && MediaRecorder.isTypeSupported(type)) return type;
    }
    return "";
}

function startRecording(){
    if(!Capture.stream){ showToast("Not connected"); return; }
    if(!window.MediaRecorder){ showToast("Recording not supported"); return; }

    const mimeType = pickRecorderMimeType();
    try{
        Recorder.recorder = new MediaRecorder(Capture.stream, mimeType ? { mimeType } : undefined);
    }catch(error){
        console.error(error);
        showToast("Recording failed to start");
        return;
    }
    Recorder.chunks = [];
    Recorder.recorder.ondataavailable = (e)=>{
        if(e.data && e.data.size > 0) Recorder.chunks.push(e.data);
    };
    Recorder.recorder.onstop = ()=>{ saveRecording(mimeType || "video/webm"); };
    Recorder.recorder.start();
    Recorder.active = true;
    Recorder.startTime = performance.now();
    updateRecordButton();
    Recorder.timerInterval = setInterval(updateRecordButton, 500);
    console.log("Recording started:", mimeType);
}

function stopRecording(){
    if(!Recorder.recorder || !Recorder.active) return;
    Recorder.recorder.stop();
    Recorder.active = false;
    clearInterval(Recorder.timerInterval);
    updateRecordButton();
}

function saveRecording(mimeType){
    const blob = new Blob(Recorder.chunks, { type:mimeType });
    const ext = mimeType.includes("mp4") ? "mp4" : "webm";
    saveBlob(blob, `hdmiview-${stamp()}.${ext}`);
    Recorder.chunks = [];
    showToast("Recording saved");
}

function toggleRecording(){
    if(Recorder.active) stopRecording(); else startRecording();
}

function formatElapsed(ms){
    const totalSec = Math.floor(ms/1000);
    const min = Math.floor(totalSec/60).toString().padStart(2,"0");
    const sec = (totalSec%60).toString().padStart(2,"0");
    return `${min}:${sec}`;
}

function updateRecordButton(){
    if(!RecordButton.el) return;
    if(Recorder.active){
        const elapsed = performance.now() - Recorder.startTime;
        RecordButton.el.textContent = `⏹ ${formatElapsed(elapsed)}`;
        RecordButton.el.style.background = "var(--error-color)";
        RecordButton.el.style.animation = "pulse 2s infinite";
    }else{
        RecordButton.el.textContent = "⏺ Rec";
        RecordButton.el.style.background = "";
        RecordButton.el.style.animation = "none";
    }
}

function createCaptureToolbarButtons(){
    const nav = document.querySelector("nav");
    if(!nav){
        console.warn("nav element not found, skipping toolbar buttons");
        return;
    }
    if(document.getElementById("screenshotButton")) return;

    const shotButton = document.createElement("button");
    shotButton.id = "screenshotButton";
    shotButton.textContent = "📷 Shot";
    shotButton.addEventListener("click", takeScreenshot);

    const recButton = document.createElement("button");
    recButton.id = "recordButton";
    recButton.textContent = "⏺ Rec";
    recButton.addEventListener("click", toggleRecording);

    nav.appendChild(shotButton);
    nav.appendChild(recButton);
    RecordButton.el = recButton;
}

window.addEventListener("load", createCaptureToolbarButtons);
window.takeScreenshot = takeScreenshot;
window.toggleRecording = toggleRecording;

/* ===== Get Cameras ===== */
async function loadDevices(){
    try{
        const devices = await navigator.mediaDevices.enumerateDevices();
        Capture.devices = devices.filter(d => d.kind === "videoinput");
        cameraSelect.innerHTML = "";
        Capture.devices.forEach((device,index)=>{
            const option = document.createElement("option");
            option.value = device.deviceId;
            option.textContent = device.label || `Camera ${index+1}`;
            cameraSelect.appendChild(option);
        });
        console.log("Camera list:", Capture.devices);
    }catch(error){
        console.error(error);
        showToast("Camera detection failed");
    }
}

/* 許可前はdeviceIdが空になることがあるため、先に権限を取ってから一覧を取り直す */
async function ensurePermissionAndDevices(){
    const hasIds = Capture.devices.length > 0 && Capture.devices.every(d => d.deviceId);
    if(hasIds) return;

    await loadDevices();
    const needsPermission = Capture.devices.length === 0 || Capture.devices.some(d => !d.deviceId);
    if(needsPermission){
        showToast("Requesting camera access...");
        const tmp = await navigator.mediaDevices.getUserMedia({ video:true, audio:false });
        tmp.getTracks().forEach(t => t.stop());
        await loadDevices();
    }
    if(Capture.devices.length === 0) throw new Error("No camera found");
}

/* ===== Quality Setting ===== */
function getQualitySetting(){
    switch(qualitySelect.value){
        case "1080p60": return { width:1920, height:1080, fps:60 };
        case "1080p30": return { width:1920, height:1080, fps:30 };
        case "720p60":  return { width:1280, height:720,  fps:60 };
        case "720p30":  return { width:1280, height:720,  fps:30 };
        case "480p30":  return { width:854,  height:480,  fps:30 };
        case "auto":    return { width:undefined, height:undefined, fps:undefined };
        default:        return { width:1920, height:1080, fps:60 };
    }
}

/* 厳しい制約から順に試す。ブラウザが勝手に低fpsフォーマットを選ぶのを防ぐ */
async function openStream(deviceId, q){
    const base = { deviceId:{ exact:deviceId } };

    if(!q.width){
        return navigator.mediaDevices.getUserMedia({ video:base, audio:false });
    }

    const attempts = [
        { width:{exact:q.width}, height:{exact:q.height}, frameRate:{exact:q.fps} },
        { width:{exact:q.width}, height:{exact:q.height}, frameRate:{min:Math.floor(q.fps*0.9), ideal:q.fps} },
        { width:{ideal:q.width}, height:{ideal:q.height}, aspectRatio:{ideal:16/9}, frameRate:{ideal:q.fps} },
        { aspectRatio:{ideal:16/9}, height:{ideal:q.height}, frameRate:{ideal:q.fps} }
    ];

    for(const [i, a] of attempts.entries()){
        try{
            const s = await navigator.mediaDevices.getUserMedia({ video:{ ...base, ...a }, audio:false });
            console.log(`制約パターン${i+1}で成功`);
            return s;
        }catch(e){
            console.warn(`制約パターン${i+1}は失敗:`, e.name);
        }
    }
    throw new Error("対応するフォーマットが見つからない");
}

/* ===== Start Capture ===== */
async function startCapture(){
    try{
        await ensurePermissionAndDevices();

        const deviceId = cameraSelect.value;
        if(!deviceId) throw new Error("No camera selected");

        const quality = getQualitySetting();
        if(Capture.stream) stopCapture();

        console.log("Quality:", quality);

        const stream = await openStream(deviceId, quality);
        Capture.stream = stream;

        const video = document.getElementById("video");
        video.srcObject = stream;
        video.disableRemotePlayback = true;
        await video.play();

        startFpsMonitor(video);
        document.getElementById("overlay").style.display = "none";
        setStatus(true, "Connected");

        const currentSelection = cameraSelect.value;
        loadDevices().then(()=>{ cameraSelect.value = currentSelection; });

        const track = stream.getVideoTracks()[0];
        const settings = track.getSettings();

        console.log("Settings:", settings);
        if(settings.width && settings.height && Math.abs(settings.width/settings.height - 16/9) > 0.05){
            console.warn(`16:9ではない映像で取得されました (${settings.width}x${settings.height})。機器が16:9の低解像度に対応していない可能性があります`);
        }
        if(track.getCapabilities){
            console.log("Capabilities:", track.getCapabilities());
        }else{
            console.warn("getCapabilities() is not supported on this browser.");
        }

        showToast(`${settings.width}×${settings.height} ${settings.frameRate || "?"}fps`);
        console.log("Connected device:", cameraSelect.selectedOptions[0].text);

    }catch(error){
        console.error(error);
        setStatus(false, "Error");
        showToast(error.message);
    }
}

/* ===== Stop ===== */
function stopCapture(){
    stopFpsMonitor();
    if(Recorder.active) stopRecording();
    if(Capture.stream){
        Capture.stream.getTracks().forEach(track => track.stop());
    }
    Capture.stream = null;
    setStatus(false, "Disconnected");
}

/* loadDevices()は初期化時には呼ばない(許可ダイアログを遅延させるため) */
window.startCapture = startCapture;
window.stopCapture = stopCapture;
window.Capture = Capture;
