(function(){
  var q=document.getElementById('q'),box=document.getElementById('qr'),IDX=window.HELP_IDX||[],sel=-1;
  function norm(s){return String(s||'').toLowerCase();}
  function run(){
    var v=norm(q.value).trim(); sel=-1;
    if(!v){box.hidden=true;return;}
    var words=v.split(/\s+/),hits=IDX.map(function(g){var t=norm(g.t),x=norm(g.x),sc=0;
      for(var i=0;i<words.length;i++){var w=words[i];if(t.indexOf(w)>=0)sc+=3;else if(x.indexOf(w)>=0)sc+=1;else return null;}
      return {g:g,sc:sc};}).filter(Boolean).sort(function(a,b){return b.sc-a.sc;}).slice(0,8);
    box.innerHTML=hits.length?hits.map(function(h){return '<a href="'+h.g.u+'">'+h.g.t+'<small>'+h.g.s+'</small></a>';}).join(''):'<div class="none">কিছু পাওয়া গেল না। অন্য শব্দে খুঁজুন।</div>';
    box.hidden=false;
  }
  if(q){q.addEventListener('input',run);
    q.addEventListener('keydown',function(e){var a=box.querySelectorAll('a');if(!a.length)return;
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();sel=(sel+(e.key==='ArrowDown'?1:-1)+a.length)%a.length;a.forEach(function(x,i){x.classList.toggle('sel',i===sel);});}
      else if(e.key==='Enter'){location.href=a[Math.max(sel,0)].getAttribute('href');}});
    document.addEventListener('click',function(e){if(!box.contains(e.target)&&e.target!==q)box.hidden=true;});
    document.addEventListener('keydown',function(e){if(e.key==='/'&&document.activeElement!==q){e.preventDefault();q.focus();}});}
  document.querySelectorAll('a.zoom').forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();
    var d=document.createElement('div');d.className='lb';d.innerHTML='<img src="'+a.getAttribute('href')+'" alt="">';d.onclick=function(){d.remove();};document.body.appendChild(d);});});
  var toc=document.querySelectorAll('.toc a');
  if(toc.length&&'IntersectionObserver' in window){var io=new IntersectionObserver(function(es){es.forEach(function(en){if(en.isIntersecting){var id=en.target.id;toc.forEach(function(a){a.classList.toggle('on',a.getAttribute('href')==='#'+id);});}});},{rootMargin:'-20% 0px -70% 0px'});
    document.querySelectorAll('.need,.step').forEach(function(s){io.observe(s);});}
})();
