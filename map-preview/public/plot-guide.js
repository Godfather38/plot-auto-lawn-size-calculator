(() => {
  const start=document.querySelector('#foxGuideStart'), guide=document.querySelector('#foxGuide'),
        hint=document.querySelector('#foxHint'),back=document.querySelector('#foxBack'),next=document.querySelector('#foxNext');
  const steps=[
    ['.search','Find the lawn','Start typing a street address and pick a suggestion, or press Find. Check the pin, or use Drop a pin to place it yourself. No address handy? Try an example.'],
    ['#measureLawn','Measure it','Choose Measure lawn to get an editable outline. The number is an estimate. If parcel data is missing, check the dashed estimate window.'],
    ['.readout','Read the result','Visible lawn and tree crowns are listed separately, with a combined total above. Lawn beneath crowns isn’t verified. Tap the total to copy it.'],
    ['.refine-actions','Fix the outline','Choose Draw lawn to add your own area. After measuring, use Edit outline, tap a shape, or select its pencil. Drag the handles, then choose Done.'],
    ['#drawingTools','Cut out pavement','Open Drawing tools for Cut out an area and Measure line. Close an outline with the first point or by pressing Enter.'],
    ['#utilitySettings','Change how you measure','Open Map & measurement settings for parcel lines, units, and Classic infrared. Classic can help when the AI won’t run; it measures vegetation, so check its outline.']
  ];
  let i=0,target;
  function show(n){
    target?.classList.remove('fox-target');i=n;
    const [selector,title,copy]=steps[n];target=document.querySelector(selector);
    target.classList.add('fox-target');target.before(guide);
    guide.hidden=false;start.setAttribute('aria-expanded','true');
    document.querySelector('#foxTitle').textContent=title;
    document.querySelector('#foxCount').textContent=(n+1)+' of '+steps.length;
    hint.textContent=copy;back.disabled=n===0;next.textContent=n===steps.length-1?'Done':'Next';
    hint.focus({preventScroll:true});
    guide.scrollIntoView({block:'nearest'});
  }
  function close(){
    target?.classList.remove('fox-target');guide.hidden=true;start.setAttribute('aria-expanded','false');start.focus();
  }
  start.onclick=()=>guide.hidden?show(0):close();
  back.onclick=()=>show(i-1);
  next.onclick=()=>i===steps.length-1?close():show(i+1);
  document.querySelector('#foxClose').onclick=close;
  guide.onkeydown=e=>{if(e.key==='Escape')close();};
})();
