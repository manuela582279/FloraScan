// Three.js device model and interaction simulation.
(function(){
var st=0,prog=0,inserted=false,busy=false,tele=document.getElementById('tele');
function rr(w,h,r,d,b){var s=new THREE.Shape(),x=-w/2,y=-h/2,P=Math.PI;s.moveTo(x+r,y);s.lineTo(x+w-r,y);s.absarc(x+w-r,y+r,r,-P/2,0);s.lineTo(x+w,y+h-r);s.absarc(x+w-r,y+h-r,r,0,P/2);s.lineTo(x+r,y+h);s.absarc(x+r,y+h-r,r,P/2,P);s.lineTo(x,y+r);s.absarc(x+r,y+r,r,P,P*1.5);
var g=new THREE.ExtrudeGeometry(s,{depth:d,bevelEnabled:true,bevelSize:b,bevelThickness:b,bevelSegments:4,curveSegments:14});g.translate(0,0,-d/2);return g}
function rp(c,x,y,w,h,r){c.beginPath();c.moveTo(x+r,y);c.arcTo(x+w,y,x+w,y+h,r);c.arcTo(x+w,y+h,x,y+h,r);c.arcTo(x,y+h,x,y,r);c.arcTo(x,y,x+w,y,r);c.closePath()}
function flower(c,cx,cy,r,col){c.fillStyle=col;for(var i=0;i<5;i++){c.save();c.translate(cx,cy);c.rotate(i*Math.PI*2/5);c.beginPath();c.ellipse(0,-r*.55,r*.3,r*.55,0,0,7);c.fill();c.restore()}c.fillStyle='#fff';c.beginPath();c.arc(cx,cy,r*.18,0,7);c.fill()}
var sc=document.createElement('canvas');sc.width=760;sc.height=580;var c=sc.getContext('2d');
function draw(){var pk='#F48FB1';c.clearRect(0,0,760,580);c.fillStyle='#141414';rp(c,0,0,760,580,46);c.fill();c.strokeStyle=pk;c.lineWidth=5;rp(c,16,16,728,548,34);c.stroke();
flower(c,150,125,62,pk);c.fillStyle='#fff';c.font='800 62px Inter,Arial,sans-serif';c.textAlign='left';c.fillText('Flora Scan',240,128);c.font='500 40px Inter,Arial,sans-serif';c.fillStyle=pk;c.fillText('Early',242,176);
var L=['Amostra','Análise','Resultado'],X=[190,380,570];
for(var i=0;i<3;i++){var on=st>=i+1||(st===0&&i===0),x=X[i],y=290;c.strokeStyle=on?pk:'#555';c.lineWidth=4;c.beginPath();c.arc(x,y,56,0,7);c.stroke();
if(st===1&&i===1){c.fillStyle='rgba(244,143,177,.25)';c.fill()}
c.fillStyle=on?pk:'#888';c.strokeStyle=c.fillStyle;
if(i===0){var g=c.createLinearGradient(x,y-26,x,y+26);g.addColorStop(0,'#7fb8ff');g.addColorStop(1,pk);c.fillStyle=g;c.beginPath();c.moveTo(x,y-28);c.bezierCurveTo(x+28,y+2,x+24,y+28,x,y+28);c.bezierCurveTo(x-24,y+28,x-28,y+2,x,y-28);c.fill()}
if(i===1){c.lineWidth=5;for(var k=1;k<=3;k++){c.beginPath();c.arc(x-16,y+14,k*13,-1.35,-.2);c.stroke()}c.beginPath();c.arc(x-16,y+14,5,0,7);c.fill()}
if(i===2){c.lineWidth=4;rp(c,x-22,y-28,44,56,6);c.stroke();c.fillRect(x-10,y-34,20,10);c.fillRect(x-12,y-6,24,4);c.fillRect(x-12,y+6,24,4);c.fillRect(x-12,y+18,14,4)}
c.fillStyle=on?'#fff':'#999';c.font='600 26px Inter,Arial,sans-serif';c.textAlign='center';c.fillText(L[i],x,388)}
c.fillStyle=st===2?pk:'#fff';c.font='500 30px Inter,Arial,sans-serif';c.textAlign='center';
c.fillText(st===0?'Pronto para iniciar o ensaio':st===1?'Analisando amostra… '+Math.round(prog)+'%':'Resultado disponível',380,446);
if(st===1){c.fillStyle='#333';rp(c,200,462,360,8,4);c.fill();c.fillStyle=pk;rp(c,200,462,Math.max(8,360*prog/100),8,4);c.fill()}
c.save();if(st>=1){c.shadowColor=pk;c.shadowBlur=36}c.fillStyle=st>=1?'#F48FB1':'#c0728f';c.beginPath();c.arc(380,525,24,0,7);c.fill();c.restore();
c.strokeStyle='#fff';c.lineWidth=4;c.beginPath();c.arc(380,525,10,-1.2,4.35);c.stroke();c.beginPath();c.moveTo(380,512);c.lineTo(380,525);c.stroke();
tx.needsUpdate=true}
var tx=new THREE.CanvasTexture(sc);tx.anisotropy=8;
var pc=document.createElement('canvas');pc.width=300;pc.height=560;var q=pc.getContext('2d');
q.fillStyle='#141414';rp(q,0,0,300,560,40);q.fill();flower(q,150,120,70,'#F48FB1');q.fillStyle='#fff';q.textAlign='center';q.font='800 44px Arial,sans-serif';q.fillText('Flora Scan',150,265);q.fillStyle='#F48FB1';q.font='500 38px Arial,sans-serif';q.fillText('Early',150,312);q.strokeStyle='#F48FB1';q.lineWidth=4;rp(q,10,10,280,540,32);q.stroke();
var ptx=new THREE.CanvasTexture(pc);

var stageSection=document.getElementById('modelo');
var W=document.getElementById('stage'),R=new THREE.WebGLRenderer({antialias:true,alpha:true});R.setPixelRatio(Math.min(devicePixelRatio,2));W.appendChild(R.domElement);
var S=new THREE.Scene(),cam=new THREE.PerspectiveCamera(40,1,.1,50);cam.position.set(3.4,1.4,7.4);
S.add(new THREE.AmbientLight(0xffffff,.85));var dl=new THREE.DirectionalLight(0xffffff,.9);dl.position.set(3,5,6);S.add(dl);
var pl=new THREE.PointLight(0xF48FB1,0,6);pl.position.set(0,.2,1.6);S.add(pl);
var ctl=new THREE.OrbitControls(cam,R.domElement);ctl.enableDamping=true;ctl.minDistance=4;ctl.maxDistance=11;ctl.enablePan=false;ctl.autoRotate=true;ctl.autoRotateSpeed=.8;ctl.addEventListener('start',function(){ctl.autoRotate=false});
var model=new THREE.Group();S.add(model);
var white=new THREE.MeshStandardMaterial({color:0xF8F8F8,roughness:.75,metalness:0});
var base=new THREE.Mesh(rr(2.4,2.4,.5,1,.06),white);model.add(base);
var scr=new THREE.Mesh(new THREE.PlaneGeometry(1.9,1.45),new THREE.MeshBasicMaterial({map:tx}));scr.position.set(0,.34,.575);model.add(scr);
var seam=new THREE.Mesh(new THREE.BoxGeometry(2.4,.02,.02),new THREE.MeshBasicMaterial({color:0xDDD5D9}));seam.position.set(0,-.5,.565);model.add(seam);
var slot=new THREE.Mesh(new THREE.PlaneGeometry(1.1,.3),new THREE.MeshBasicMaterial({color:0x1A1618}));slot.position.set(0,-.88,.572);model.add(slot);
var sg=new THREE.Group(),sb=new THREE.Mesh(rr(.7,.28,.12,2,.03),white);sg.add(sb);
var cap=new THREE.Mesh(rr(.76,.34,.14,.5,.03),new THREE.MeshStandardMaterial({color:0xEDE7EA,roughness:.7}));cap.position.z=1.2;sg.add(cap);
var pn=new THREE.Mesh(new THREE.PlaneGeometry(.58,1.08),new THREE.MeshBasicMaterial({map:ptx}));pn.rotation.x=-Math.PI/2;pn.position.set(0,.176,-.05);sg.add(pn);
var tg={x:2.7,y:-.88,z:1.4,r:.5};sg.position.set(tg.x,tg.y,tg.z);sg.rotation.y=tg.r;model.add(sg);
var sh=document.createElement('canvas');sh.width=sh.height=128;var sx=sh.getContext('2d'),gr=sx.createRadialGradient(64,64,0,64,64,64);gr.addColorStop(0,'rgba(236,107,154,.35)');gr.addColorStop(1,'rgba(236,107,154,0)');sx.fillStyle=gr;sx.fillRect(0,0,128,128);
var shd=new THREE.Mesh(new THREE.PlaneGeometry(5,5),new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(sh),transparent:true,depthWrite:false}));shd.rotation.x=-Math.PI/2;shd.position.y=-1.9;S.add(shd);

function size(){var w=W.clientWidth,h=W.clientHeight;if(!w||!h)return;R.setSize(w,h,false);cam.aspect=w/h;cam.position.z=w/h<.9?9.4:7.4;cam.updateProjectionMatrix()}
new ResizeObserver(size).observe(W);
size();
var t0=performance.now();
var animationFrame=0;
var sectionVisible=false;
function loop(){animationFrame=0;if(!sectionVisible||document.hidden)return;var t=(performance.now()-t0)/1000;model.position.y=Math.sin(t*1.3)*.07;
['x','y','z'].forEach(function(a){sg.position[a]+=(tg[a]-sg.position[a])*.07});sg.rotation.y+=(tg.r-sg.rotation.y)*.07;
pl.intensity+=((st>=1?1.6+Math.sin(t*5)*.4:0)-pl.intensity)*.1;ctl.update();R.render(S,cam);animationFrame=requestAnimationFrame(loop)}
function updateAnimation(){var shouldAnimate=sectionVisible&&!document.hidden;if(shouldAnimate&&!animationFrame){size();animationFrame=requestAnimationFrame(loop)}else if(!shouldAnimate&&animationFrame){cancelAnimationFrame(animationFrame);animationFrame=0}}
var visibilityObserver=new IntersectionObserver(function(entries){sectionVisible=entries[0].isIntersecting;updateAnimation()},{threshold:.01});
visibilityObserver.observe(stageSection);
document.addEventListener('visibilitychange',updateAnimation);
draw();updateAnimation();

var bI=document.getElementById('bIns'),bS=document.getElementById('bSim');
function setT(s){tele.textContent=s}
function insert(){if(busy)return;busy=true;
if(!inserted){setT('● Inserindo cartucho');tg={x:0,y:-.88,z:2.4,r:0};setTimeout(function(){tg.z=1.2},900);setTimeout(function(){inserted=true;busy=false;bI.textContent='Remover Cartucho';setT('● Cartucho detectado')},1900)}
else{st=0;prog=0;draw();setT('● Removendo cartucho');tg.z=2.4;setTimeout(function(){tg={x:2.7,y:-.88,z:1.4,r:.5};inserted=false;busy=false;bI.textContent='Inserir Cartucho';setT('● Dispositivo em espera')},900)}}
function sim(){if(busy||st===1)return;var go=function(){st=1;prog=0;setT('● Análise em andamento');var iv=setInterval(function(){prog+=2.5;if(prog>=100){clearInterval(iv);prog=100;st=2;setT('● Resultado disponível')}draw()},90)};
if(!inserted){insert();setTimeout(go,2100)}else{st=0;go()}}
bI.onclick=insert;bS.onclick=sim;
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(draw);
})();
