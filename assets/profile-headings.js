/* Native game profile glyphs. Accessible text remains available to the editor. */
// The public build has no glyph data: headings then stay normal text in the CSS fonts.
(()=>{
 'use strict';
 const font=window.BAG2ProfileGlyphs;if(!font){document.documentElement.classList.add('plain-headings');return;}
 const NS='http://www.w3.org/2000/svg';
 // Keep the native weight and height; condense only the horizontal advance.
 const HORIZONTAL_SCALE=2/3;
 const selector='h2,h3,.tool-issue strong,.format-strip strong,.modebar button';
 // The game font has no Spanish letters: they are the plain letter with a mark above it, and the two opening marks are turned round.
 const MARKS={'\u0301':'M2 -4h2v1h-2zM1 -3h2v1h-2z','\u0303':'M0 -3h1v1h-1zM1 -4h2v1h-2zM3 -3h2v1h-2zM5 -4h1v1h-1z','\u0308':'M0 -4h2v2h-2zM4 -4h2v2h-2z'};
 const TURNED={'\u00bf':'?','\u00a1':'!'};
 function word(text){
  const svg=document.createElementNS(NS,'svg');let x=0;const paths=[];
  for(const letter of text){const [base,mark]=letter.normalize('NFD'),raw=TURNED[base]||base;const c=raw.replace(/[’‘]/g,"'").replace(/[–—]/g,'-'),g=font.glyphs[c]||font.glyphs[c.toUpperCase()]||font.glyphs['?'];if(!g)continue;
   for(const [index,path] of Object.entries(g.layers)){const p=document.createElementNS(NS,'path');p.setAttribute('d',path);p.setAttribute('transform',TURNED[base]?`rotate(180 ${x+g.width/2} ${font.height/2}) translate(${x} 0)`:`translate(${x} 0)`);p.setAttribute('fill',font.palette[index]);paths.push(p);}// Like the letters: light inside, with a dark edge.
   if(MARKS[mark])for(const edge of [true,false]){const p=document.createElementNS(NS,'path');p.setAttribute('d',MARKS[mark]);p.setAttribute('transform',`translate(${x+Math.round(g.width/2)-3} 1)`);p.setAttribute('fill',font.palette[edge?1:15]);if(edge){p.setAttribute('stroke',font.palette[1]);p.setAttribute('stroke-width','2');}paths.push(p);}x+=g.width;
  }
  svg.setAttribute('viewBox',`0 0 ${Math.max(1,x)} ${font.height}`);svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');svg.setAttribute('class','profile-word');svg.setAttribute('preserveAspectRatio','none');svg.style.width=(x/font.height*HORIZONTAL_SCALE)+'em';svg.style.height='1em';svg.append(...paths);return svg;
 }
 function render(el){
  const text=el.textContent.trim().replace(/\s+/g,' ');if(!text||el.dataset.nativeHeading===text&&el.querySelector('.profile-a11y'))return;
  const hidden=document.createElement('span');hidden.className='profile-a11y';hidden.textContent=text;
  const ink=document.createElement('i');ink.className='profile-ink';ink.setAttribute('aria-hidden','true');for(const w of text.split(' '))ink.append(word(w));
  el.dataset.nativeHeading=text;el.classList.add('native-profile-heading');el.replaceChildren(hidden,ink);
 }
 let queued=false;
 function schedule(){if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;document.querySelectorAll(selector).forEach(render);});}
 new MutationObserver(schedule).observe(document.body,{subtree:true,childList:true,characterData:true});schedule();
})();
