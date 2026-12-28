import { createServer } from "vite";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";

const fixture = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/css/variables.css"><link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/components.css"><link rel="stylesheet" href="/css/report-card.css">
<link rel="stylesheet" href="/css/fonts.css"></head><body>
<main style="width:570px;overflow:hidden"><article class="report-card" style="zoom:.65">
<header class="report-card__header"><img class="report-card__logo" src="/assets/logo.png"><div>
<h2 class="report-card__school-name">Example Junior and Senior School</h2><p class="report-card__motto">Strive to excel</p></div>
<p class="report-card__address">NAIROBI · SCHOOL OFFICE</p></header>
<div class="report-card__banner">TERM 3 2026: ENDTERM</div>
<div class="report-card__student"><img class="report-card__photo" src="/hold.png"><table class="report-card__info-table"><tbody>
<tr><th>Name</th><td>Sample Learner</td><th>Adm No</th><td>008</td></tr>
<tr><th>Class</th><td>Grade 8 Blue</td><th>Gender</th><td>Recorded</td></tr>
<tr><th>Exam</th><td>ENDTERM</td><th>Assessment No</th><td>A-2004</td></tr></tbody></table></div>
<h4 class="report-card__section-title">Performance Summary</h4>
<table class="report-card__summary-table"><thead><tr><th>Total Marks</th><th>Mean Marks</th><th>Mean Grade</th><th>Total Pts</th><th>Overall Position</th></tr></thead>
<tbody><tr><td>663.0/900</td><td>73.67%</td><td>EE1</td><td>70</td><td>1/12</td></tr></tbody></table>
<h4 class="report-card__section-title">Pathway Performance</h4><div class="report-card__pathways">${["STEM","Social Sciences","Arts & Sports Science"].map((x,i)=>'<div class="report-card__pathway"><div class="report-card__pathway-name">'+x+'</div><div class="report-card__pathway-value">'+[84,62,78][i]+'.0%</div><div>26 pts</div></div>').join("")}</div>
<h4 class="report-card__section-title">Subject Performance</h4>
<div class="table-wrap"><table class="report-card__subject-table"><thead><tr><th>Subject</th><th>Score</th><th>Grade</th><th>Pts</th><th>Rank</th><th>Remarks</th><th>Teacher</th></tr></thead>
<tbody>${["Agriculture","CRE","Creative Arts","English","Integrated Science","Kiswahili","Mathematics","Pre-Technical Studies","Social Studies"].map((x,i)=>'<tr><td>'+x+'</td><td>'+[90,56,78,73,86,56,78,82,64][i]+'.0</td><td>EE1</td><td>8</td><td>1/12</td><td>Excellent</td><td>A.O.</td></tr>').join("")}</tbody></table></div>
<h4 class="report-card__section-title">Current Subject Performance Trend</h4><div class="report-card__chart">${["AGR","CRE","CRA","ENG","SCI","KIS","MAT","PRE","SOC"].map((x,i)=>'<div class="report-card__chart-col"><div class="report-card__chart-gain">+3.0</div><div class="report-card__chart-val">'+[90,56,78,73,86,56,78,82,64][i]+'</div><div class="report-card__chart-bar" style="height:'+ [90,56,78,73,86,56,78,82,64][i] +'%;background:var(--color-primary-600)"></div><div class="report-card__chart-lbl">'+x+'</div></div>').join("")}</div>
<div class="report-card__remarks"><div class="report-card__remark-box"><h4>Class Teacher Remarks</h4><textarea>Saved text</textarea><div class="report-card__cursive-sig">Sample Teacher</div><div class="report-card__sign-line">Sign: ........................ Date: 17 Oct 2026</div><div class="report-card__signer">Class Teacher</div></div>
<div class="report-card__remark-box"><h4>Principal Remarks</h4><p>Excellent achievement. Keep aiming high and support classmates where possible.</p><div class="report-card__cursive-sig">Sample Principal</div><div class="report-card__sign-line">Sign: ........................ Date: 17 Oct 2026</div><div class="report-card__signer">Principal</div></div></div>
<div class="report-card__dates"><span>School Closes On: 17 Oct 2026</span><span>Next Term Begins: 11 Jan 2027</span></div>
</article></main>
<script type="module" nonce="fixture">
  import { renderElementToPdfBlob, downloadPdfsAsZip } from "/js/services/pdf.util.js";
  const card = document.querySelector(".report-card");
  card.querySelector("textarea").value = "Edited remarks from the preview. The learner has achieved a strong result this term.";
  const pending = document.createElement("link");
  pending.rel = "stylesheet"; pending.href = "/hold.css";
  document.head.append(pending);
  window.run = async (mode) => {
    const started = Date.now();
    const failures = [];
    let blob;
    if (mode === "zip") {
      const create = URL.createObjectURL;
      const click = HTMLAnchorElement.prototype.click;
      try {
        URL.createObjectURL = value => { blob = value; return create.call(URL, value); };
        HTMLAnchorElement.prototype.click = () => {};
        await downloadPdfsAsZip(["first.pdf","second.pdf"].map(filename => ({filename, build() {
          const copy = card.cloneNode(true);
          copy.querySelector(".report-card__photo").removeAttribute("src");
          document.body.append(copy);
          return copy;
        }})), "class.zip", { scale: 2 });
      } finally { URL.createObjectURL = create; HTMLAnchorElement.prototype.click = click; }
    } else {
      blob = await renderElementToPdfBlob(card, { scale: 2, imageTimeout: 750 });
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { data: bytes.toBase64(), elapsed: Date.now() - started, frames: document.querySelectorAll(".html2canvas-container").length };
  };
</script></body></html>`;

const server = await createServer({ configFile: false, appType: "custom", server: { host: "127.0.0.1", port: 5198, strictPort: true } });
server.middlewares.use((req,res,next) => {
  if (req.url === "/hold.png" || req.url === "/hold.css") return;
  if (req.url !== "/report-fixture") return next();
  res.setHeader("Content-Type","text/html");
  res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self' 'nonce-fixture'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; frame-src https://www.google.com https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'");
  res.end(fixture);
});
await server.listen();
const profile = await mkdtemp(join(tmpdir(), "eeskia-report-smoke-"));
const browser = spawn("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", ["--headless", "--remote-debugging-port=0", "--user-data-dir="+profile, "--disable-gpu", "--disable-crash-reporter", "--no-first-run", "about:blank"], { windowsHide: true });
let socket;
try {
  const debug = await new Promise((resolve,reject) => {
    browser.on("error",reject); browser.on("exit",code=>reject(new Error("Edge exited "+code)));
    browser.stderr.on("data", data=>{const address = data.toString().match(/DevTools listening on ws:\/\/([^/]+)/)?.[1]; if(address) resolve("http://"+address);});
  });
  const tab = await fetch(debug+"/json/new?http://127.0.0.1:5198/report-fixture",{method:"PUT"}).then(res=>res.json());
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(resolve=>socket.addEventListener("open",resolve,{once:true}));
  let id=0;
  const command = (method,params={})=>new Promise((resolve,reject)=>{
    const current=++id;
    const timer=setTimeout(()=>reject(new Error("Browser command timed out: "+method)),45000);
    const listener=event=>{
      const res=JSON.parse(event.data);
      if(res.id!==current) return;
      clearTimeout(timer);
      socket.removeEventListener("message",listener);
      if(res.error) reject(new Error(res.error.message));
      else resolve(res.result);
    };
    socket.addEventListener("message",listener);
    socket.send(JSON.stringify({id:current,method,params}));
  });
  for(let i=0;i<90;i++){
    if((await command("Runtime.evaluate",{expression:"typeof window.run === 'function'"})).result.value) break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  for(const mode of ["single","zip"]){
    const response=await command("Runtime.evaluate",{expression:"window.run("+JSON.stringify(mode)+")",awaitPromise:true,returnByValue:true});
    if(response.exceptionDetails) throw new Error(response.exceptionDetails.exception.description);
    const { data, elapsed, frames }=response.result.value;
    const bytes=Buffer.from(data,"base64");
    if(mode==="single"){
      if(bytes.subarray(0,5).toString()!=="%PDF-") throw new Error("Invalid PDF");
      await writeFile(".restored-report-sample.pdf",bytes);
      console.log({mode,elapsed,frames,bytes:bytes.length});
    } else {
      const zip=await JSZip.loadAsync(bytes);
      const names=Object.keys(zip.files);
      if(names.length!==2) throw new Error("Expected two reports");
      for(const name of names) if((await zip.file(name).async("nodebuffer")).subarray(0,5).toString()!=="%PDF-") throw new Error("Bad archive entry");
      console.log({mode,elapsed,frames,names});
    }
  }
} finally {
  socket?.close(); browser.kill();
  server.httpServer?.closeAllConnections(); await server.close();
  await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{});
}
