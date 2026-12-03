/* Pure relationship model plus a small, local-only coachmark tour. */
(function(root) {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const resolved = task => Boolean(task && task.status==='done' && (!task.requiresVerification || task.verifiedAt));
  function emptyPlanMarkup({organizer=false,canCreate=false,planBuilder=false,hasArchived=false}={}) {
    const title=organizer?'Start your event plan':canCreate?'No shared tasks yet':'The shared plan is still empty';
    const copy=organizer
      ?(hasArchived?'No active tasks in this plan. ':'No tasks have been added yet. ')+(hasArchived?'Add a task':'Add the first task')+' to Shared tasks, like “Confirm the venue” or “Make a packing list.” You can add an owner, a date, or links as the plan takes shape.'
      :canCreate?'Add a task for yourself or leave it unassigned for someone to claim. The organizer manages the event plan and schedule.'
        :hasArchived?'There are no active tasks right now. When work appears, accept responsibility for your tasks, share progress and report what’s done.':'The organizer can add the first tasks. When work appears, accept responsibility for your tasks, share progress and report what’s done.';
    const builder=organizer&&planBuilder;
    const hint=builder?'<p id="emptyPlanBuilderHint" class="muted">Want a head start? Use a starter checklist or make an optional AI draft in the plan builder. Opening the planner does not call AI.</p>':'';
    const actions=(organizer||canCreate?'<button type="button" class="btn btn-primary" data-action="add-task" id="overviewAddTask">Add task</button>':'<button type="button" class="btn btn-secondary" data-view="team">View people</button>')
      +(builder?'<button type="button" class="btn btn-secondary" data-action="draft-plan" aria-describedby="emptyPlanBuilderHint">Open plan builder</button><button type="button" class="btn btn-secondary" data-action="invite">Invite a teammate</button>':'');
    return '<section class="panel empty-plan" aria-labelledby="emptyPlanHeading"><h2 class="section-title" id="emptyPlanHeading">'+title+'</h2><p>'+copy+'</p><div class="form-actions">'+actions+'</div>'+hint+'</section>';
  }
  function readiness(task,tasks) {
    const index=new Map(tasks.map(t=>[t.id,t]));
    const links=task.dependencies || [],required=links.filter(l=>l.kind!=='related');
    const unavailable=required.filter(l=>!index.get(l.taskId)||index.get(l.taskId).archivedAt);
    const open=required.filter(l=>!resolved(index.get(l.taskId))||index.get(l.taskId)?.archivedAt);
    const dependents=task.archivedAt?[]:tasks.filter(t=>!t.archivedAt&&(t.dependencies||[]).some(l=>l.taskId===task.id&&l.kind!=='related'));
    const label=resolved(task)?'Complete':unavailable.length?'Required work unavailable':task.reportedAt&&task.requiresVerification&&!task.verifiedAt?'Awaiting verification':open.length?`Waiting on ${open.length} prerequisite${open.length===1?'':'s'}`:task.status==='blocked'?required.length?'Ready to resume':'Blocked · review update':'No prerequisite blockers';
    return {open,unavailable,required,related:links.filter(l=>l.kind==='related'),dependents,label, tone:resolved(task)?'complete':open.length||task.status==='blocked'?'waiting':'ready'};
  }
  function graph(tasks, visible=tasks, focusId='') {
    const index=new Map(tasks.map(t=>[t.id,t]));
    const neighbors=new Map(tasks.map(t=>[t.id,new Set()]));
    for(const task of tasks) for(const link of task.dependencies||[]){
      if(!index.has(link.taskId)||link.taskId===task.id)continue;
      neighbors.get(task.id).add(link.taskId);
      neighbors.get(link.taskId).add(task.id);
    }
    const selected=new Set((focusId?[index.get(focusId)].filter(Boolean):visible).slice(0,80).map(t=>t.id));
    const queue=[...selected];
    for(let i=0;i<queue.length&&selected.size<200;i++) {
      for(const next of neighbors.get(queue[i])||[])if(!selected.has(next)&&selected.size<200){selected.add(next);queue.push(next);}
    }
    const nodes=tasks.filter(t=>selected.has(t.id)),depth=new Map(),visiting=new Set(),cycles=new Set();
    function level(id) {
      if(depth.has(id))return depth.get(id);
      if(visiting.has(id)){cycles.add(id);return 0;}
      visiting.add(id);
      const required=(index.get(id)?.dependencies||[]).filter(l=>l.kind!=='related'&&selected.has(l.taskId));
      const value=Math.min(24,required.length?1+Math.max(...required.map(l=>level(l.taskId))):0);
      visiting.delete(id);depth.set(id,value);return value;
    }
    nodes.forEach(t=>level(t.id));
    // Keep each connected group together and use the opposite columns as
    // guides when ordering a column. Unlinked tasks go after the groups.
    const positions=new Map(),visited=new Set(),groups=[],unlinked=[];
    for(const task of nodes){
      if(visited.has(task.id))continue;
      const component=[task.id];visited.add(task.id);
      for(let i=0;i<component.length;i++)for(const next of neighbors.get(component[i])){
        if(selected.has(next)&&!visited.has(next)){visited.add(next);component.push(next);}
      }
      if(component.length===1)unlinked.push(task.id);
      else groups.push(component);
    }
    let top=62;
    for(const component of groups){
      const columns=new Map(),ranks=new Map();
      for(const id of component){
        const col=depth.get(id),list=columns.get(col)||[];
        ranks.set(id,list.length);list.push(id);columns.set(col,list);
      }
      const sorted=[...columns.keys()].sort((a,b)=>a-b);
      for(const sweep of [sorted,[...sorted].reverse(),sorted]){
        for(const col of sweep){
          const column=columns.get(col),score=new Map();
          for(const id of column){
            const adjacent=[...neighbors.get(id)].filter(next=>ranks.has(next)&&depth.get(next)!==col);
            score.set(id,adjacent.length?adjacent.reduce((sum,next)=>sum+ranks.get(next),0)/adjacent.length:ranks.get(id));
          }
          column.sort((a,b)=>score.get(a)-score.get(b)||ranks.get(a)-ranks.get(b));
          column.forEach((id,row)=>ranks.set(id,row));
        }
      }
      const height=Math.max(...[...columns.values()].map(column=>column.length));
      for(const [col,column] of columns)column.forEach((id,row)=>{
        positions.set(id,{x:24+col*312,y:top+(row+(height-column.length)/2)*166});
      });
      top+=height*166+20;
    }
    unlinked.forEach((id,i)=>positions.set(id,{x:24+(i%2)*312,y:top+Math.floor(i/2)*166}));
    nodes.sort((a,b)=>positions.get(a.id).y-positions.get(b.id).y||positions.get(a.id).x-positions.get(b.id).x);
    const edges=nodes.flatMap(t=>(t.dependencies||[]).filter(l=>selected.has(l.taskId)).map(l=>({from:l.taskId,to:t.id,kind:l.kind==='related'?'related':'dependency'})));
    return {nodes,edges,positions,width:Math.max(312,...[...positions.values()].map(p=>p.x+288)),height:Math.max(240,...[...positions.values()].map(p=>p.y+160)),truncated:!focusId&&visible.length>80||selected.size>=200,cycles:cycles.size>0};
  }
  function graphMarkup(tasks,visible,focusId='',members=[]) {
    const model=graph(tasks,visible,focusId),h=escape;
    if(!model.nodes.length)return '<p class="planning-empty">No tasks match. Clear search or filters to see the map.</p>';
    const lines=model.edges.map(edge=>{
      const a=model.positions.get(edge.from),b=model.positions.get(edge.to),related=edge.kind==='related';
      const reverse=a.x>b.x,ax=a.x+(reverse?0:264),ay=a.y+66,bx=b.x+(reverse?264:0),by=b.y+66, bend=reverse?-30:30;
      const path=a.x===b.x?`M${ax},${ay} C${ax+28},${ay} ${ax+28},${by} ${ax},${by}`:`M${ax},${ay} C${ax+bend},${ay} ${bx-bend},${by} ${bx},${by}`;
      return `<path d="${path}" class="map-edge ${related?'map-edge-related':''}" ${related?'':'marker-end="url(#task-map-arrow)"'}/>`;
    }).join('');
    const cards=model.nodes.map(task=>{
      const p=model.positions.get(task.id),r=readiness(task,tasks),person=task.owner?(members.find(m=>m.id===task.owner)?.name||'Assigned'):'Unassigned';
      return `<button type="button" class="map-task map-task-${r.tone} ${task.id===focusId?'map-task-focused':''}" style="left:${p.x}px;top:${p.y}px" data-action="task" data-id="${h(task.id)}" aria-label="${h(task.title)}. ${h(r.label)}. ${h(person)}. ${r.related.length} related links. Open task"><span class="map-task-category">${h(task.category||'Task')}</span><strong>${h(task.title)}</strong><span class="map-task-readiness">${h(r.label)}</span><span class="map-task-foot">${h(person)}${r.dependents.length?` · Unblocks ${r.dependents.length}`:''}${r.related.length?` · ${r.related.length} related`:''}</span></button>`;
    }).join('');
    return `<div class="map-legend"><span><i></i>Required before completion →</span><span><i class="related"></i>Related · can run in parallel</span><span>Click a task to see why it’s linked.</span></div>${focusId?'<button class="text-button map-clear" data-action="map-clear">Show all tasks</button>':''}${model.truncated?'<p class="notice">Showing a bounded map. Search for a task to focus its connections.</p>':''}${model.cycles?'<p class="notice">Some saved required links form a loop. Review those relationships before completing tasks.</p>':''}<div class="task-map-scroll" role="region" aria-label="Task dependency map, scroll to explore" tabindex="0"><div class="task-map-canvas" style="width:${model.width}px;height:${model.height}px"><span class="map-direction">Prerequisite work <span aria-hidden="true">→</span> Work it unlocks</span><svg width="${model.width}" height="${model.height}" aria-hidden="true"><defs><marker id="task-map-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs>${lines}</svg>${cards}</div></div>`;
  }
  function createTour({navigate,isOrganizer,storageKey}) {
    let box,step=0,previousFocus,resizeObserver;
    const steps=()=>{
      const organizer=isOrganizer();
      return [
        {view:'overview',target:'#overviewHeader .overview-head, #overviewHeader .page-heading',title:'Welcome to Weft. Bring the plan together.',copy:organizer?'Replace scattered chats and spreadsheets with one shared home for your event: live progress, quick task entry, owners, dates, and event-day plans. Skip or reopen Quick tour any time from More.':'You’ve been invited to this shared event workspace. Overview highlights your next steps, open blockers, and live progress. Skip or reopen Quick tour any time from More.'},
        {view:'tasks',target:'#tasksQuickTaskForm, #taskSearch',title:organizer?'Add and update work quickly':'Find and update your tasks',copy:organizer?'Drop in tasks from quick add, change statuses inline (To do, In progress, Blocked, Done), click the left checkbox to mark complete, or open any task to set due dates and owners.':'Check My tasks for work assigned to you or claim unassigned tasks. Open any task to post progress updates, request a due-date change, or report completion (organizers verify tasks before marking them Done).'},
        {view:'tasks',target:'.task-view-switch',title:'Link tasks & view Link map',copy:'Open any task to link Required prerequisites (must finish before marking complete) or Related parallel tasks—then switch to Link map here to inspect the full chain.'},
        {view:'timeline',target:'.page-heading',title:'From getting ready to the day itself',copy:'Timeline keeps preparation deadlines separate from your event-day schedule using the same tasks—not a second checklist. Clock time alone never marks work complete.'},
        {view:'info',target:'#eventInfo',title:'Keep guests, files, and budget together',copy:'Event info holds your shared guest list and files—guest attendance is recorded manually and no RSVP messages are sent. Budget tracks estimates, commitments, and recorded payments separately (organizer-only edits).'},
        {view:'team',target:'#navMore, .page-heading',title:organizer?'Coordinate your team and extra tools':'Your team, extra tools, and your own projects',copy:organizer?'Invite teammates from People so every task has a clear owner. Secondary tools—Private details (organizer-only vault), Team updates, Wrap up, Email briefing, and Project settings—stay tucked neatly under More tools in the sidebar.':'See who’s planning with you in People, and find Team updates or Wrap up under More tools. Ready to run your own event? Open All projects in the top-left anytime.'},
        ...(organizer?[{view:'overview',target:'#thoughtPartner',title:'Suggestions here. Ask Weft is coming soon.',copy:'Enable optional automatic suggestions in this sidebar. Add or dismiss them; nothing is added automatically. Ask Weft will return when it is ready. Rule-based checks are labeled separately.'}]:[]),
      ];
    };
    const remember=()=>{try{localStorage.setItem(storageKey,'seen');}catch{}};
    const currentTarget=()=>[...document.querySelectorAll(steps()[step].target)].find(target=>!target.closest('[hidden],[inert]')&&target.getBoundingClientRect().width>0);
    function position() {
      if(!box)return;
      const target=currentTarget(),rect=target?.getBoundingClientRect();
      document.querySelectorAll('.tour-highlight').forEach(el=>el.classList.remove('tour-highlight'));
      if(target&&!target.closest('[hidden]'))target.classList.add('tour-highlight');
      const width=Math.min(328,window.innerWidth-24),height=box.offsetHeight||220;
      const left=rect?Math.max(12,Math.min(window.innerWidth-width-12,rect.left)):Math.max(12,window.innerWidth-width-20);
      const below=rect&&rect.bottom+height+16<window.innerHeight;
      box.style.width=width+'px';box.style.left=left+'px';box.style.top=Math.max(12,Math.min(window.innerHeight-height-12,rect?(below?rect.bottom+12:rect.top-height-12):80))+'px';
    }
    function close({restoreFocus=true}={}) {
      if(!box)return;
      resizeObserver?.disconnect();resizeObserver=null;
      remember();box?.remove();box=null;
      document.querySelectorAll('.tour-highlight').forEach(el=>el.classList.remove('tour-highlight'));
      if(restoreFocus&&previousFocus?.isConnected)previousFocus.focus({preventScroll:true});
      previousFocus=null;
    }
    function show(next=step) {
      const s=steps()[next];if(navigate(s.view)===false)return false;step=next;
      if(!box){box=document.createElement('section');box.className='quick-tour';box.setAttribute('role','dialog');box.setAttribute('aria-modal','false');box.setAttribute('aria-labelledby','quickTourTitle');document.body.append(box);}
      box.innerHTML=`<div class="quick-tour-top"><span>QUICK TOUR · ${step+1} / ${steps().length}</span><button type="button" data-tour="close" aria-label="Close quick tour">×</button></div><h2 id="quickTourTitle">${escape(s.title)}</h2><p>${escape(s.copy)}</p><div class="quick-tour-actions"><button type="button" data-tour="close" class="text-button">Skip tour</button><span>${step?'<button type="button" data-tour="back" class="btn btn-secondary btn-small">Back</button>':''}<button type="button" data-tour="next" class="btn btn-primary btn-small">${step===steps().length-1?'Done':'Next'}</button></span></div>`;
      box.onclick=event=>{const action=event.target.closest('[data-tour]')?.dataset.tour;if(action==='close')close();if(action==='back')show(step-1);if(action==='next'){if(step===steps().length-1)close();else show(step+1);}};
      resizeObserver?.disconnect();
      const target=currentTarget();
      if(target&&typeof ResizeObserver!=='undefined'){resizeObserver=new ResizeObserver(position);resizeObserver.observe(target);}
      position();box.querySelector('[data-tour="next"]').focus({preventScroll:true});
      return true;
    }
    function start(){previousFocus=document.activeElement;if(show(0))remember();}
    window.addEventListener('resize',position);window.addEventListener('scroll',position,true);
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&box){event.preventDefault();event.stopImmediatePropagation();close();}},true);
    return {start,close,offer(){try{if(localStorage.getItem(storageKey))return;}catch{return;}start();}};
  }
  function sidebarMessage(event,frame,origin) {
    const data=event.data;
    if(!frame||event.origin!==origin||event.source!==frame.contentWindow||!data||data.type!=='weft-plan-sidebar')return null;
    if(data.event==='state'&&typeof data.dirty==='boolean'&&typeof data.busy==='boolean')return data;
    if(data.event==='height'&&Number.isFinite(data.height))return {event:'height',height:Math.max(240,Math.min(1600,data.height))};
    return data.event==='applied'?{event:'applied'}:null;
  }
  function createSidebar({getUrl,onApplied,notify}) {
    let dirty=false,busy=false,automaticFeed=false;
    let overviewView,otherView;
    const frame=()=>document.getElementById('planningSidebarFrame');
    window.addEventListener('message',event=>{
      const current=frame(),message=sidebarMessage(event,current,location.origin);if(!message)return;
      if(message.event==='state'){dirty=message.dirty;busy=message.busy;}
      if(message.event==='height')current.style.height=message.height+'px';
      if(message.event==='applied')onApplied();
    });
    return {
      open(mode='suggestions',automatic=false){
        automaticFeed=automatic;
        const slot=document.getElementById('planningSidebarSlot');if(!slot)return;
        if(frame() && (frame().dataset.mode||'suggestions')!==mode){if(busy){notify('Please wait for the AI request to finish.');return;}if(dirty&&!window.confirm('Discard unsaved assistant edits and switch AI tools?'))return;frame().remove();dirty=false;busy=false;}
        if(!frame()){const element=document.createElement('iframe');element.id='planningSidebarFrame';element.dataset.mode=mode;element.title=mode==='assistant'?'Create tasks with Weft':'Enhance this plan with AI';element.src=getUrl(mode);slot.append(element);}
        slot.hidden=false;const actions=document.getElementById('planningSidebarActions');if(actions)actions.hidden=true;
        if(!automatic)slot.querySelector('button')?.focus({preventScroll:true});
      },
      hide(){const slot=document.getElementById('planningSidebarSlot');if(slot)slot.hidden=true;const actions=document.getElementById('planningSidebarActions');if(actions){actions.hidden=false;actions.querySelector('button').focus({preventScroll:true});}},
      active:()=>!!frame(),
      unsaved:()=>!!frame()&&!automaticFeed&&(dirty||busy),
      canLeave(){if(!frame()||automaticFeed)return true;if(busy){notify('Please wait for the AI review request to finish.');return false;}return !dirty||window.confirm('Discard unsaved AI review edits and leave this view?');},
      reset(){dirty=false;busy=false;},
      refresh(){frame()?.contentWindow.postMessage({type:'weft-context-changed'},location.origin);},
      render(container,markup,view){
        if(!overviewView||!container.contains(overviewView)){
          overviewView=document.createElement('div');otherView=document.createElement('div');
          overviewView.dataset.workspaceView='overview';otherView.dataset.workspaceView='current';
          container.replaceChildren(overviewView,otherView);
        }
        overviewView.hidden=view!=='overview';overviewView.inert=view!=='overview';
        otherView.hidden=view==='overview';otherView.inert=view==='overview';
        if(view==='overview'){
          if(frame())this.preserve(overviewView,markup);
          else overviewView.innerHTML=markup;
          otherView.replaceChildren();
        }else otherView.innerHTML=markup;
        // Never detach or reparent a live iframe: either operation reloads its document.
        // Keeping Overview mounted preserves the feed's styles, controls and request state.
      },
      preserve(container,markup){
        const next=document.createElement('template');next.innerHTML=markup;
        for(const id of ['overviewHeader','overviewMain','overviewEmail','overviewActivity','overviewSuggestions']){
          const before=container.querySelector('#'+id),after=next.content.querySelector('#'+id);if(before&&after)before.replaceWith(after);
        }
        // Keep the mounted review document in place; workspace refreshes must not destroy edits or restart requests.
      },
    };
  }
  function createAgentPopup({getUrl,onApplied}) {
    let dialog,frame,dirty=false,busy=false,contextRequest=0,pendingContext=null;
    const offerContext=()=>{if(pendingContext&&frame?.contentWindow)frame.contentWindow.postMessage(pendingContext,location.origin);};
    window.addEventListener('message',event=>{
      if(frame&&event.origin===location.origin&&event.source===frame.contentWindow){
        if(event.data?.type==='weft-task-breakdown-ready')offerContext();
        if(event.data?.type==='weft-task-breakdown-received'&&event.data.requestId===pendingContext?.requestId)pendingContext=null;
      }
      const message=sidebarMessage(event,frame,location.origin);if(!message)return;
      if(message.event==='state'){dirty=message.dirty;busy=message.busy;}
      if(message.event==='applied')onApplied();
    });
    return {
      open(context){
        if(context&&typeof context.title==='string'&&context.title.trim()&&context.title.length<=180)pendingContext={type:'weft-task-breakdown',requestId:++contextRequest,title:context.title};
        if(!dialog){
          dialog=document.createElement('dialog');dialog.className='weft-agent-popup';dialog.setAttribute('aria-labelledby','weftAgentTitle');
          const header=document.createElement('header'),title=document.createElement('h2'),close=document.createElement('button');
          title.id='weftAgentTitle';title.textContent='Ask Weft';close.type='button';close.className='icon-button';close.textContent='×';close.setAttribute('aria-label','Close Ask Weft');close.onclick=()=>dialog.close();
          header.append(title,close);frame=document.createElement('iframe');frame.title='Ask Weft — conversation and research';frame.src=getUrl();dialog.append(header,frame);document.body.append(dialog);
        }
        if(!dialog.open)dialog.showModal();
        offerContext();
      },
      unsaved:()=>!!frame&&(dirty||busy),
    };
  }
  function relatedChecklistTitles(value) {
    if(typeof value!=='string'||value.length>2000)throw new Error('Paste at most 2,000 characters of checklist text.');
    const lines=value.split(/\r\n?|\n|\u2028|\u2029/).map((line,index)=>{
      const title=line.trimStart().replace(/^(?:[-*+•]|[0-9]{1,4}[.)])(?:\s+|$)/u,'')
        .replace(/^(?:\[[ xX]\]|[☐☑☒✓✔])(?:\s+|$)/u,'').trim();
      if(title.length>180)throw new Error('Shorten line '+(index+1)+' to 180 characters or fewer.');
      return title;
    }).filter(Boolean);
    if(!lines.length||lines.length>8)throw new Error('Paste between 1 and 8 task titles, one per line.');
    return lines;
  }
  function reconcileRelatedChecklist(titles,previous=[],sameText=false) {
    // An edited source can make duplicate titles ambiguous even when its
    // parsed titles are identical (for example, swapping two numbered lines).
    const same=sameText&&titles.length===previous.length&&titles.every((title,index)=>previous[index].sourceTitle===title);
    const used=new Set();
    const rows=titles.map((sourceTitle,index)=>{
      const matches=same?[previous[index]]:titles.indexOf(sourceTitle)===titles.lastIndexOf(sourceTitle)
        ?previous.filter(row=>row.sourceTitle===sourceTitle):[];
      if(matches.length===1){used.add(matches[0]);return {...matches[0]};}
      return {sourceTitle,title:sourceTitle,scope:'',selected:false};
    });
    return {rows,discarded:previous.some(row=>!used.has(row)&&(row.selected||row.scope!==''||row.title!==row.sourceTitle))};
  }
  function relatedChecklistReview(titles,h) {
    return '<p>Choose which smaller steps to add. Edit any title and describe an optional Done when result. Every new task starts unassigned and To do, without a date. Related work never blocks completion of the original task.</p>'+
      titles.map((item,index)=>{const {title,scope=''}=typeof item==='string'?{title:item}:item;
        return '<fieldset class="related-review-row" data-related-row><legend>Step '+(index+1)+'</legend><label class="check-field"><input type="checkbox" data-related-include> Include step '+(index+1)+'</label><label class="field">Title for step '+(index+1)+'<input data-related-title maxlength="180" value="'+h(title)+'"></label><label class="field">Done when for step '+(index+1)+' (optional)<textarea data-related-scope maxlength="500" rows="2">'+h(scope)+'</textarea></label></fieldset>';
      }).join('');
  }
  root.GatherPlanningUI={emptyPlanMarkup,readiness,graph,graphMarkup,createTour,sidebarMessage,createSidebar,createAgentPopup,relatedChecklistTitles,reconcileRelatedChecklist,relatedChecklistReview};
})(globalThis);
