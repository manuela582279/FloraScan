// Simulated thyroid result dashboard.
var M=[{n:'TSH',u:'mUI/L',lo:.4,hi:4,max:10},{n:'T3',u:'pg/mL',lo:2.3,hi:4.2,max:6},{n:'T4 livre',u:'ng/dL',lo:.9,hi:1.7,max:3}];
var P={normal:{t:'Eutireoidismo: leitura dentro do esperado',v:[1.8,3.1,1.3],sy:['Energia estável','Sono e humor regulares','Peso estável'],rc:['Mantenha o monitoramento periódico','Leve o histórico do app às consultas de rotina']},
hipo:{t:'Alerta de hipotireoidismo: TSH elevado, T4 reduzido',v:[8.9,1.9,.6],sy:['Cansaço e sonolência','Sensação de frio e pele seca','Ganho de peso e queda de cabelo','Constipação'],rc:['Procure um médico, de preferência endocrinologista','Confirme com exames laboratoriais de sangue','Evite iniciar qualquer tratamento por conta própria']},
hiper:{t:'Alerta de hipertireoidismo: TSH suprimido, T4 elevado',v:[.08,5.4,2.5],sy:['Palpitações e ansiedade','Sensação de calor e suor excessivo','Perda de peso sem causa clara','Tremores e insônia'],rc:['Procure um médico em breve','Confirme com exames laboratoriais de sangue','Relate sintomas como palpitações ao profissional']}};
function show(k){var p=P[k],h='';document.getElementById('pt').textContent=p.t;
M.forEach(function(m,i){var v=p.v[i],st=v<m.lo?'Baixo':v>m.hi?'Alto':'Normal';
h+='<div class="bm"><div class="t"><span>'+m.n+' · '+v+' '+m.u+'</span><span class="tag '+(st!=='Normal'?'x':'')+'">'+st+'</span></div><div class="track"><div class="band" style="left:'+m.lo/m.max*100+'%;width:'+(m.hi-m.lo)/m.max*100+'%"></div><div class="fill" data-w="'+Math.max(2,Math.min(100,v/m.max*100))+'"></div></div></div>'});
document.getElementById('bars').innerHTML=h;
document.getElementById('sy').innerHTML=p.sy.map(function(s){return'<li>'+s+'</li>'}).join('');
document.getElementById('rc').innerHTML=p.rc.map(function(s){return'<li>'+s+'</li>'}).join('');
requestAnimationFrame(function(){requestAnimationFrame(function(){document.querySelectorAll('.fill').forEach(function(f){f.style.width=f.dataset.w+'%'})})})}
document.getElementById('tabs').addEventListener('click',function(e){var b=e.target.closest('.tab');if(!b)return;document.querySelectorAll('.tab').forEach(function(t){t.classList.remove('on')});b.classList.add('on');show(b.dataset.k)});
show('normal');
