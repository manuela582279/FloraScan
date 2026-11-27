// Page-wide interface effects.
// Marquee
var mt='ANÁLISE SALIVAR NÃO INVASIVA<span>•</span>TRIAGEM DE HIPOTIREOIDISMO E HIPERTIREOIDISMO<span>•</span>RESULTADOS EM MINUTOS<span>•</span>MONITORAMENTO INTELIGENTE<span>•</span>';
document.getElementById('mq').innerHTML=mt+mt+mt+mt;
// reveal
var io=new IntersectionObserver(function(e){e.forEach(function(x){if(x.isIntersecting){x.target.classList.add('in');io.unobserve(x.target)}})},{threshold:.15});
document.querySelectorAll('.rv').forEach(function(el){io.observe(el)});
