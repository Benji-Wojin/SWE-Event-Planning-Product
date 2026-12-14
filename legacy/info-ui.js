(function (root) {
  'use strict';
  function create({
    h,
    openDialog,
    closeDialog,
    toast,
    saveLock,
    isDialogOpen,
    getWorkspace,
    onLoaded,
  }) {
    let state = null,
      host = null,
      tab = 'guests',
      query = '',
      type = '',
      arrival = '',
      archived = false,
      timer,
      loadTicket = 0;
    const G = root.GatherGuests;
    const endpoint = (extra = {}) => {
      const p = new URLSearchParams(extra);
      if (root.GatherMode?.demo) {
        p.set('demo', '1');
        p.set('as', root.GatherMode.actor);
      } else p.set('project', root.GatherMode?.projectId || 'main');
      return '/api/info?' + p;
    };
    const opts = (values, value) =>
      values
        .map(
          (item) =>
            `<option value="${h(item)}" ${item === value ? 'selected' : ''}>${h(item === 'unknown' ? 'Not recorded' : item.charAt(0).toUpperCase() + item.slice(1))}</option>`,
        )
        .join('');
    const bytes = (n) =>
      n < 1024 * 1024
        ? Math.ceil(n / 1024) + ' KB'
        : (n / 1024 / 1024).toFixed(1) + ' MB';
    const stamp = (record) =>
      h(record.updatedName) +
      ' · ' +
      h(new Date(record.updatedAt).toLocaleDateString());
    const availability = { available:'Can attend', maybe:'Maybe', unavailable:'Cannot attend' };
    const dateLabel = date => new Date(date+'T12:00:00Z').toLocaleDateString(undefined,{weekday:'short',year:'numeric',month:'short',day:'numeric',timeZone:'UTC'});
    const formatNote = value => h(value).replace(/\n/g, '<br>');
    function eventOverviewMarkup(summary) {
      const ev = getWorkspace?.()?.event || null;
      const details = state?.details || {};
      const notes = [
        ['Venue & setup notes', details.venueNotes],
        ['Parking, entrance & accessibility', details.parkingAccess],
        ['Dress code / what to bring', details.dressCode],
        ['General event notes', details.generalNotes],
      ].filter(([, value]) => typeof value === 'string' && value.trim());
      if (!ev && !notes.length && !state?.identity?.admin) return '';
      const isHosted = Boolean(root.GatherMode && !root.GatherMode.demo);
      const settingsHref = isHosted
        ? '/setup?project=' + encodeURIComponent(root.GatherMode.projectId || 'main')
        : '';
      const eventDateText = ev?.date && /^\d{4}-\d{2}-\d{2}$/.test(ev.date)
        ? dateLabel(ev.date)
        : 'Date not set yet';
      const cateringText = ev?.cateringDeadline && /^\d{4}-\d{2}-\d{2}$/.test(ev.cateringDeadline)
        ? dateLabel(ev.cateringDeadline)
        : '';
      const guestExpected = Number(ev?.guestCount) || 0;
      const dietaryPending = Number(ev?.dietaryOutstanding) || 0;
      const settingSummary = [
        ev ? (ev.outdoor ? 'Outdoors' : 'Indoors') : '',
        ev?.transportNeeded ? 'Organized transport' : '',
      ].filter(Boolean).join(' · ');
      const factsHtml = ev ? `<div class="event-facts-grid">
        <div class="event-fact">
          <span class="event-fact-label">Event date</span>
          <strong class="event-fact-value">${h(eventDateText)}</strong>
          <span class="event-fact-meta">${h(ev.timeZone || 'Time zone not set')}</span>
        </div>
        <div class="event-fact">
          <span class="event-fact-label">Venue / location</span>
          <strong class="event-fact-value">${h(ev.location?.trim() || 'Location not set yet')}</strong>
          <span class="event-fact-meta">${h(settingSummary || 'Venue details in Project settings')}</span>
        </div>
        <div class="event-fact">
          <span class="event-fact-label">Expected guests</span>
          <strong class="event-fact-value">${guestExpected ? h(guestExpected + ' expected') : 'Not set yet'}</strong>
          <span class="event-fact-meta">${h(summary.total + ' on guest list' + (summary.attending ? ' · ' + summary.attending + ' attending' : '') + (dietaryPending ? ' · ' + dietaryPending + ' dietary pending' : ''))}</span>
        </div>
        <div class="event-fact">
          <span class="event-fact-label">${cateringText ? 'Catering cutoff' : 'Logistics'}</span>
          <strong class="event-fact-value">${h(cateringText || (ev.outdoor ? 'Outdoor setup' : 'Indoor setup'))}</strong>
          <span class="event-fact-meta">${h(cateringText ? (settingSummary || 'Catering deadline') : (ev.transportNeeded ? 'Organized transport needed' : 'No organized transport'))}</span>
        </div>
      </div>` : '';
      const notesHtml = notes.length
        ? `<div class="event-notes-grid">${notes.map(([label, value]) => `<div class="event-note-block"><h3>${h(label)}</h3><p>${formatNote(value)}</p></div>`).join('')}</div>${details.updatedAt ? `<p class="event-notes-meta muted">Updated by ${stamp(details)}</p>` : ''}`
        : `<div class="event-notes-empty"><p class="muted">${state.identity.admin ? 'Add venue instructions, parking/access info, dress code, or shared team notes so nobody has to dig through group chats.' : 'No venue or event notes have been added yet.'}</p>${state.identity.admin ? '<button type="button" class="btn btn-secondary btn-small" data-info-edit-notes>Add venue &amp; event notes</button>' : ''}</div>`;
      return `<section class="panel event-details-card" aria-labelledby="eventDetailsHeading">
        <div class="panel-heading">
          <div><h2 class="section-title" id="eventDetailsHeading">Event details &amp; venue notes</h2></div>
          ${state.identity.admin ? `<div class="event-details-actions"><button type="button" class="btn btn-secondary btn-small" data-info-edit-notes>${notes.length ? 'Edit notes' : 'Add notes'}</button>${settingsHref ? `<a class="btn btn-secondary btn-small" href="${h(settingsHref)}" target="_top">Edit event settings</a>` : ''}</div>` : ''}
        </div>
        ${factsHtml}
        <div class="event-notes-section">${notesHtml}</div>
      </section>`;
    }
    function notesDialog() {
      if (!state?.identity?.admin) return;
      const details = state.details || {};
      const revision = state.revision,
        requestId = crypto.randomUUID();
      openDialog(
        'Venue & event notes',
        `<form id="eventNotesForm">
          <label class="field">Venue &amp; setup notes<textarea name="venueNotes" rows="3" maxlength="3000" placeholder="Room name, load-in doors, AV/Wi-Fi info, setup rules…">${h(details.venueNotes || '')}</textarea></label>
          <label class="field section-gap">Parking, entrance &amp; accessibility<textarea name="parkingAccess" rows="2" maxlength="1500" placeholder="Parking lot, transit stop, check-in entrance, step-free access…">${h(details.parkingAccess || '')}</textarea></label>
          <label class="field section-gap">Dress code / what to bring<input name="dressCode" maxlength="400" placeholder="e.g. Smart casual · bring student ID or jacket for outdoors" value="${h(details.dressCode || '')}"></label>
          <label class="field section-gap">General event notes<textarea name="generalNotes" rows="3" maxlength="3000" placeholder="Shared logistics, rainy-day backup plan, or day-of contacts for the team…">${h(details.generalNotes || '')}</textarea></label>
          <p class="notice section-gap">Visible to everyone on this project. Keep private booking codes or contracts in Private details instead.</p>
          <div class="form-actions"><button class="btn btn-primary" type="submit">Save notes</button></div>
        </form>`,
        '',
        false,
        'info',
      );
      const form = document.getElementById('eventNotesForm');
      form.addEventListener('submit', (event) => {
        const data = new FormData(form);
        return submit(form, event, () =>
          save(
            {
              action: 'eventNotes',
              notes: {
                venueNotes: String(data.get('venueNotes') || ''),
                parkingAccess: String(data.get('parkingAccess') || ''),
                dressCode: String(data.get('dressCode') || ''),
                generalNotes: String(data.get('generalNotes') || ''),
              },
              revision,
              requestId,
            },
            'Event & venue notes saved.',
          ),
        );
      });
    }
    function datePollMarkup() {
      const polls=state.datePolls||[];
      return `<div class="page-heading"><h1>Date availability</h1><div class="header-actions"><button class="btn btn-secondary btn-small" data-info-refresh>Refresh</button>${state.identity.admin?'<button class="btn btn-primary" data-info-new-poll>Propose dates</button>':''}</div></div><div class="filter-tabs" role="group" aria-label="Event info views"><button class="filter-tab" aria-pressed="false" data-info-tab="guests">Guest list</button><button class="filter-tab" aria-pressed="false" data-info-tab="files">Files</button><button class="filter-tab active" aria-pressed="true" data-info-tab="dates">Date availability</button></div><p class="notice">Project-team planning only. Your name and availability responses are visible to project members. This is not a guest RSVP, booking or commitment. No event date, activity time or task changes automatically, and no messages are sent.</p><p class="muted">Only the organizer proposes dates and closes or reopens polls. Each person can change only their own response. Recorded responses may include former project members; missing responses are not a “cannot attend”.</p><div class="availability-polls">${polls.map(poll=>`<section class="panel"><div class="panel-heading"><h2>${h(poll.title)}</h2><span class="chip">${poll.closedAt?'Closed':'Open'}</span></div><p>Dates in ${h(poll.timeZone)} · ${poll.responses.length} recorded response${poll.responses.length===1?'':'s'}</p><p class="muted">Proposed by ${h(poll.createdName)} · ${h(new Date(poll.createdAt).toLocaleDateString())}. Date options stay fixed; propose another poll if they need to change.</p><ul class="availability-dates">${poll.dates.map(date=>{
        const answers=poll.responses.map(response=>({name:response.name,answer:response.answers.find(answer=>answer.date===date)?.availability||''}));
        const key=poll.id+'-'+date;
        return `<li><strong>${h(dateLabel(date))}</strong><p>${Object.entries(availability).map(([value,label])=>`${answers.filter(row=>row.answer===value).length} ${h(label.toLowerCase())}`).join(' · ')}</p><details data-info-responses="${h(key)}"><summary data-info-poll-summary="${h(key)}">Recorded responses for ${h(dateLabel(date))}</summary>${answers.length?`<ul>${answers.map(row=>`<li>${h(row.name)} · ${h(availability[row.answer]||'No response for this date')}</li>`).join('')}</ul>`:'<p class="muted">No responses recorded.</p>'}</details></li>`;
      }).join('')}</ul><div class="inline">${!poll.closedAt?`<button class="btn btn-secondary" data-info-poll-vote="${h(poll.id)}">${poll.responses.some(row=>row.actor===state.identity.actor)?'Edit':'Record'} my availability<span class="sr-only"> for ${h(poll.title)}</span></button>`:''}${state.identity.admin?`<button class="text-button" data-info-poll-close="${h(poll.id)}">${poll.closedAt?'Reopen':'Close'} poll<span class="sr-only"> ${h(poll.title)}</span></button>`:''}</div></section>`).join('')||'<section class="panel"><h2>No date options yet</h2><p>The organizer can propose dates for the team to compare before agreeing when to meet.</p></section>'}</div>`;
    }
    async function request(data, extra, signal) {
      const response = await fetch(endpoint(extra), {
        method: data ? 'POST' : 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
        headers: data
          ? {
              'X-Gather-Request': '1',
              ...(data instanceof FormData
                ? {}
                : { 'Content-Type': 'application/json' }),
            }
          : {},
        body: data
          ? data instanceof FormData
            ? data
            : JSON.stringify(data)
          : undefined,
      });
      let value;
      try {
        value = await response.json();
      } catch {
        const error = new Error(
          'Event info could not be loaded. Retry when your connection returns.',
        );
        if (!response.ok) error.status = response.status;
        throw error;
      }
      if (!response.ok) {
        const error = new Error(value?.error || 'Unable to save event info.');
        error.status = response.status;
        throw error;
      }
      return value;
    }
    function error(form, error) {
      let node = form.querySelector('.form-error');
      if (!node) {
        node = document.createElement('p');
        node.className = 'form-error';
        node.setAttribute('role', 'alert');
        form.prepend(node);
      }
      node.textContent = error.message;
    }
    const accessDenied = error => [401, 403, 404].includes(error.status);
    function loadError(error) {
      // A denial invalidates the cache too: remounting must not reveal it
      // while the next request is pending. Ignore any older in-flight load.
      const ownedDialog = isDialogOpen('info');
      const restoreFocus = ownedDialog || host?.contains(document.activeElement);
      ++loadTicket;
      state = null;
      if (accessDenied(error) && ownedDialog) closeDialog();
      if (host?.isConnected) host.innerHTML =
        '<h1>Event info</h1><p class="notice" role="alert">' +
        h(error.message) +
        '</p><button class="btn btn-secondary" data-info-refresh>Retry</button>';
      if (restoreFocus && !isDialogOpen()) host?.querySelector('[data-info-refresh]')?.focus();
    }
    async function submit(form, event, action) {
      event.preventDefault();
      event.stopPropagation();
      if (form.dataset.saving) return;
      const release = saveLock(
        form.closest('#dialog') || form,
        event.submitter,
      );
      try {
        await action();
      } catch (e) {
        if (accessDenied(e)) {
          loadError(e);
        } else error(form, e);
      } finally {
        release();
      }
    }
    function markup() {
      return '<div id="eventInfo"><h1>Event info</h1><p class="muted" role="status">Loading…</p></div>';
    }
    function rows() {
      const matches = G.guestSearch(query);
      return (state?.guests || []).filter(
        (g) =>
          Boolean(g.archivedAt) === archived &&
          (!type || g.type === type) &&
          (!arrival || (arrival === 'arrived') === !!g.arrival?.at) &&
          matches(g),
      );
    }
    const hasGuestFilters = () => Boolean(query || type || arrival);
    const guestResultText = count => `${count} ${archived ? 'archived' : 'active'} ${count===1?'guest':'guests'} shown.`;
    function updateGuestResults() {
      if(tab!=='guests'||!state)return;
      const guests=rows();
      const listNode=host.querySelector('[data-info-list]');
      if(listNode)listNode.innerHTML=list(guests);
      const status=host.querySelector('[data-info-guest-results]');
      const count=guestResultText(guests.length);
      if(status&&status.textContent!==count)status.textContent=count;
      const clear=host.querySelector('[data-info-clear-filters]');
      if(clear)clear.hidden=!hasGuestFilters();
    }
    const guestNameKey = guest => String(guest.name??'').trim().toLocaleLowerCase();
    const guestDetails = guest => [guest.type,guest.group,guest.email||guest.phone].filter(Boolean);
    const guestTableLabel = label => `<span class="guest-table-label" aria-hidden="true">${label}</span>`;
    function guestTable(guests) {
      const names=new Map(), scope=h(endpoint());
      for(const guest of state.guests) {
        if(Boolean(guest.archivedAt)!==archived)continue;
        const key=guestNameKey(guest);
        names.set(key,(names.get(key)||0)+1);
      }
      const label=archived?'Archived guest list':'Active guest list';
      return `<div class="info-table-wrap guest-roster"><table class="info-table guest-table" role="table" aria-labelledby="guestTableCaption"><caption class="sr-only" id="guestTableCaption">${label}</caption><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader" class="guest-col-name">Guest / contact</th><th scope="col" role="columnheader" class="guest-col-arrival">Arrival record</th><th scope="col" role="columnheader" class="guest-col-rsvp">RSVP response</th><th scope="col" role="columnheader" class="guest-col-type">Type</th><th scope="col" role="columnheader" class="guest-col-group">Group</th><th scope="col" role="columnheader" class="guest-col-actions"><span class="sr-only">Actions</span></th></tr></thead><tbody role="rowgroup">${guests.map(g=>{
        const key=h(g.id), multiple=names.get(guestNameKey(g))>1;
        const title=h([g.name,...(multiple?guestDetails(g):[])].join(' · '));
        const arrived=!!g.arrival?.at, arrivalAction=arrived?'Review arrival':'Record arrival', editAction=archived?'View guest':'Edit guest';
        const stateText=arrived?`<strong>Arrival recorded</strong><span>${h(new Date(g.arrival.at).toLocaleString())} · ${h(g.arrival.name)}</span>`:'No arrival recorded';
        return `<tr role="row"><th class="guest-identity" scope="row" role="rowheader"><strong>${h(g.name)}</strong><span>${h(g.email||g.phone||'No contact details')}</span></th><td role="cell" class="guest-arrival-cell"><div class="guest-arrival-state">${stateText}</div>${!archived?`<button type="button" class="btn ${arrived?'btn-secondary':'btn-primary'} btn-small" data-info-arrival="${key}" data-info-guest-scope="${scope}" aria-label="${arrivalAction} for ${title}">${arrivalAction}</button>`:''}</td><td role="cell">${guestTableLabel('RSVP')}${h(g.attendance==='unknown'?'Not recorded':g.attendance)}</td><td role="cell">${guestTableLabel('Type')}${h(g.type)}</td><td role="cell">${guestTableLabel('Group')}${h(g.group||'—')}</td><td role="cell" class="guest-row-actions"><button class="text-button" type="button" data-info-guest="${key}" data-info-guest-scope="${scope}" aria-label="${editAction} for ${title}">${editAction}</button></td></tr>`;
      }).join('')}</tbody></table></div>`;
    }
    function list(guests) {
      if (tab === 'files') {
        const files = state.files.filter(
          (f) => Boolean(f.archivedAt) === archived,
        );
        return files.length
          ? '<ul class="info-files">' +
              files
                .map(
                  (f) =>
                    `<li><div><strong>${h(f.name)}</strong><p class="muted">${bytes(f.size)} · ${stamp(f)}</p></div><div class="info-file-actions">${!archived ? `<a class="btn btn-secondary btn-small" href="${h(endpoint({ file: f.id }))}" download>Download</a>` : ''}${f.canArchive ? `<button class="text-button" data-info-archive-file="${h(f.id)}">${archived ? 'Restore' : 'Archive'}</button>` : ''}</div></li>`,
                )
                .join('') +
              '</ul>'
          : '<p class="notice">' +
              (archived ? 'No archived files.' : 'No files yet.') +
              '</p>';
      }
      return (guests.length
          ? guestTable(guests)
          : '<p class="notice">' +
            (hasGuestFilters()
              ? 'No guests match these filters.'
              : archived
                ? 'No archived guests.'
                : 'No guests yet. Add one or import a CSV.') +
            '</p>'
      );
    }
    function render() {
      if (!host?.isConnected || !state) return;
      const active = document.activeElement;
      const focus = host.contains(active)
        ? [...active.attributes].find((attribute) =>
            attribute.name.startsWith('data-info-'),
          )
        : null;
      const selection =
        focus && active.tagName === 'INPUT'
          ? [active.selectionStart, active.selectionEnd]
          : null;
      const summary = G.arrivalSummary(state.guests);
      const guests=tab==='guests'?rows():[];
      const expanded=new Set([...(host.querySelectorAll?.('details[data-info-responses][open]')||[])].map(el=>el.dataset.infoResponses));
      if(tab==='dates') host.innerHTML=datePollMarkup();
      else host.innerHTML = `<div class="page-heading"><h1>Event info</h1><div class="header-actions"><button class="btn btn-secondary btn-small" data-info-refresh>Refresh</button>${tab === 'guests' && !archived ? '<button class="btn btn-secondary" data-info-import>Import CSV</button><button class="btn btn-primary" data-info-add>Add guest</button>' : tab === 'files' && !archived && state.uploadsAvailable === true ? '<button class="btn btn-primary" data-info-upload>Upload file</button>' : ''}</div></div>${eventOverviewMarkup(summary)}<section class="panel"><div class="toolbar"><div class="filter-tabs" role="group" aria-label="Event info views">${[
        ['guests', 'Guest list'],
        ['files', 'Files'],
        ['dates', 'Date availability'],
      ]
        .map(
          ([key, label]) =>
            `<button class="filter-tab ${tab === key ? 'active' : ''}" aria-pressed="${tab === key}" data-info-tab="${key}">${label}</button>`,
        )
        .join(
          '',
        )}</div><label class="check-field"><input type="checkbox" data-info-archived ${archived ? 'checked' : ''}> Archived</label></div><p class="info-access muted">${tab === 'guests' ? 'Guests are contacts, not project members. No messages are sent. Arrival records are manual, separate from RSVP responses, and are not a live headcount or a release/safeguarding system.' : 'Shared with project members. Downloads require sign-in.'}</p>${tab === 'files' && state.uploadsAvailable !== true ? '<p class="notice" role="status">File uploads are unavailable. You can still manage the guest list.</p>' : ''}${tab === 'guests' ? `<p class="info-arrival-summary" role="status">Active guest list: <strong>${summary.arrived} arrival record${summary.arrived === 1 ? '' : 's'}</strong> · ${summary.attending} RSVP attending · ${summary.total} guest record${summary.total === 1 ? '' : 's'}. Totals exclude archived guests and do not change with filters.</p><div class="info-filters"><label class="field"><span class="sr-only">Find a guest</span><input type="search" data-info-search value="${h(query)}" placeholder="Name, email, phone or group…"></label><select data-info-type aria-label="Filter guest type"><option value="">All types</option>${opts(G.types, type)}</select><select data-info-arrival-filter aria-label="Filter arrival records"><option value="" ${!arrival ? 'selected' : ''}>All arrival records</option><option value="waiting" ${arrival === 'waiting' ? 'selected' : ''}>No arrival recorded</option><option value="arrived" ${arrival === 'arrived' ? 'selected' : ''}>Arrival recorded</option></select><button type="button" class="btn btn-secondary" data-info-clear-filters ${hasGuestFilters()?'':'hidden'}>Clear filters</button></div><p class="info-count muted" data-info-guest-results role="status">${guestResultText(guests.length)}</p>` : ''}<div data-info-list>${list(guests)}</div></section>`;
      for(const el of host.querySelectorAll?.('details[data-info-responses]')||[])el.open=expanded.has(el.dataset.infoResponses);
      if (focus) {
        const next = [...host.querySelectorAll('button,input,select,summary')].find(
          (element) => element.getAttribute(focus.name) === focus.value,
        );
        next?.focus({ preventScroll: true });
        if(!next&&tab==='guests'&&['data-info-arrival','data-info-guest'].includes(focus.name))
          host.querySelector('[data-info-search]')?.focus({preventScroll:true});
        if (selection && next?.setSelectionRange && selection[0] !== null)
          next.setSelectionRange(...selection);
      }
    }
    async function load(quiet = false) {
      const target = host;
      const ticket = ++loadTicket;
      try {
        const next = await request();
        if (ticket !== loadTicket || host !== target || !target?.isConnected)
          return;
        const identityChanged = state && JSON.stringify(next.identity) !== JSON.stringify(state.identity);
        if (identityChanged && isDialogOpen('info')) {
          closeDialog();
          toast('Your project identity changed. Reopen the editor to review the current values.');
        }
        if (!state || next.revision !== state.revision || next.uploadsAvailable !== state.uploadsAvailable || identityChanged || !quiet) {
          state = next;
          render();
          onLoaded?.();
        }
      } catch (e) {
        if (
          ticket === loadTicket &&
          host === target &&
          target?.isConnected &&
          (!quiet || accessDenied(e))
        ) {
          loadError(e);
        }
      }
    }
    async function save(data, message = 'Event info saved.') {
      ++loadTicket;
      state = await request(data);
      ++loadTicket;
      render();
      closeDialog();
      toast(message);
    }
    function pollForm(title,contents,onSave,message) {
      const revision=state.revision,requestId=crypto.randomUUID();
      openDialog(title,`<form id="datePollForm">${contents}<p class="notice">Shared with this project’s members only. No event settings or tasks change.</p><div class="form-actions"><button class="btn btn-primary" type="submit">Save</button><button class="text-button" type="button" data-poll-reload>Reload saved polls</button></div></form>`,'',false,'info');
      const form=document.getElementById('datePollForm');
      form.addEventListener('submit',event=>{
        // Disabled controls are omitted by native FormData. Capture first;
        // submit's save lock then protects exactly these reviewed values.
        const data=new FormData(form);
        return submit(form,event,()=>save({...onSave(data),revision,requestId},message));
      });
      form.querySelector('[data-poll-reload]').addEventListener('click',()=>{if(form.dataset.saving)return;closeDialog();void load();});
      return form;
    }
    function newPollDialog() {
      if(!state.identity.admin)return;
      const zone=getWorkspace?.()?.event?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone;
      const commonZones=[
        ['America/Los_Angeles','Pacific Time — Los Angeles, San Francisco'],
        ['America/Denver','Mountain Time — Denver'],
        ['America/Phoenix','Mountain Time (no DST) — Phoenix'],
        ['America/Chicago','Central Time — Chicago, Austin'],
        ['America/New_York','Eastern Time — New York, Boston'],
        ['America/Anchorage','Alaska Time — Anchorage'],
        ['Pacific/Honolulu','Hawaii Time — Honolulu'],
        ['Europe/London','London (GMT/BST)'],
        ['Europe/Paris','Paris, Berlin, Madrid (CET)'],
        ['Asia/Kolkata','India — Mumbai, Bengaluru (IST)'],
        ['Asia/Singapore','Singapore, Hong Kong (SGT)'],
        ['Asia/Tokyo','Tokyo (JST)'],
        ['Australia/Sydney','Sydney (AET)'],
        ['UTC','UTC — Coordinated Universal Time'],
      ];
      const commonIds=new Set(commonZones.map(([id])=>id));
      const extraZones=(typeof Intl.supportedValuesOf==='function'?Intl.supportedValuesOf('timeZone'):[])
        .filter(id=>!commonIds.has(id));
      if(zone&&!commonIds.has(zone)&&!extraZones.includes(zone))extraZones.unshift(zone);
      const zoneSelect=`<select name="timeZone" required><optgroup label="Common time zones">${commonZones.map(([id,label])=>`<option value="${h(id)}"${zone===id?' selected':''}>${h(label)}</option>`).join('')}</optgroup><optgroup label="All time zones">${extraZones.map(id=>`<option value="${h(id)}"${zone===id?' selected':''}>${h(id.replace(/_/g,' '))}</option>`).join('')}</optgroup></select>`;
      const option=index=>`<label class="field" for="poll-option-${index}">Proposed date ${index}<input id="poll-option-${index}" name="date" type="date" ${index<=2?'required':''}></label>`;
      const form=pollForm('Propose event dates',`<label class="field">Poll title<input name="title" required maxlength="160"></label><label class="field section-gap">Dates are in this time zone${zoneSelect}</label><p class="muted">Choose 2–12 different dates. Leave extra rows blank. These options will stay fixed so saved responses keep their meaning.</p><div data-poll-options class="form-grid">${option(1)+option(2)}</div><button class="text-button section-gap" type="button" data-poll-add-date>Add another date</button>`,data=>({action:'createDatePoll',poll:{title:data.get('title'),timeZone:data.get('timeZone'),dates:data.getAll('date').filter(Boolean)}}),'Date options saved. No event date was changed.');
      let count=2;
      const add=form.querySelector('[data-poll-add-date]');
      add.addEventListener('click',()=>{
        if(form.dataset.saving||count>=12)return;
        const box=document.createElement('div');box.innerHTML=option(++count);
        const label=box.firstElementChild;form.querySelector('[data-poll-options]').append(label);
        label.querySelector('input').focus();add.hidden=count>=12;
      });
    }
    function pollVoteDialog(id) {
      const poll=(state?.datePolls||[]).find(row=>row.id===id), identity=state?.identity;
      if(!poll||poll.closedAt||!arrivalIdentity(identity)||root.GatherAccessLost)return;
      const dates=poll.dates, target=host, scope=endpoint(), allowRetry=!root.GatherMode?.demo;
      const ownChoices = row => {
        const responses=row.responses.filter(response=>response?.actor===identity.actor);
        if(responses.length>1||(responses.length&&!Array.isArray(responses[0].answers)))
          throw new Error('Could not confirm the latest responses.');
        const byDate=new Map();
        for(const answer of responses[0]?.answers||[]){
          if(!dates.includes(answer?.date)||byDate.has(answer.date)||
            typeof answer.availability!=='string'||!Object.hasOwn(availability,answer.availability))
            throw new Error('Could not confirm the latest responses.');
          byDate.set(answer.date,answer.availability);
        }
        return dates.map(date=>byDate.get(date) ?? '');
      };
      let baseline;
      try{baseline=ownChoices(poll);}catch{toast('Could not read your saved answers. Refresh event info and try again.');return;}
      let revision=state.revision, phase='ready', sending=false, reading=false,
        pending=null, retryAllowed=false, comparison=null;
      openDialog('Your date availability',`<form id="datePollForm"><h3>${h(poll.title)}</h3><p>Calendar dates in ${h(poll.timeZone)}. Your name and choices will be visible to the project team.</p>${dates.map((date,index)=>`<label class="field section-gap">${h(dateLabel(date))}<select name="${h(date)}"><option value="">No response for this date</option>${Object.entries(availability).map(([value,label])=>`<option value="${value}" ${baseline[index]===value?'selected':''}>${h(label)}</option>`).join('')}</select></label>`).join('')}<p class="muted">Saving replaces only your answers. Choose “No response” for every date to clear your response.</p><p class="notice" data-poll-notice role="status" tabindex="-1" hidden></p><div data-poll-conflicts hidden></div><div class="form-actions"><button class="btn btn-primary" type="submit">Save</button><button class="btn btn-secondary" type="button" data-poll-review hidden>Review latest responses</button><button class="text-button" type="button" data-poll-retry hidden>Retry original save</button></div></form>`,'',false,'info');
      const form=document.getElementById('datePollForm'),
        notice=form.querySelector('[data-poll-notice]'), conflicts=form.querySelector('[data-poll-conflicts]'),
        saveButton=form.querySelector('button[type="submit"]'), reviewButton=form.querySelector('[data-poll-review]'),
        retryButton=form.querySelector('[data-poll-retry]');
      const live=()=>host===target&&target?.isConnected&&scope===endpoint()&&!root.GatherAccessLost&&
        sameArrivalIdentity(state?.identity,identity)&&document.getElementById('datePollForm')===form;
      const fields=dates.map(date=>form.elements.namedItem(date));
      const valid=value=>value===''||Object.hasOwn(availability,value);
      const same=(a,b)=>a.length===b.length&&a.every((answer,i)=>answer===b[i]);
      function draft() {
        const values=fields.map(field=>field?.value);
        if(values.some(value=>typeof value!=='string'||!valid(value)))throw new Error('Review your answers before saving.');
        return values;
      }
      function show(text,focus=false) {
        notice.textContent=text;
        notice.hidden=!text;
        saveButton.setAttribute('aria-disabled',String(phase!=='ready'));
        reviewButton.hidden=phase==='ready';
        retryButton.hidden=!pending||!retryAllowed;
        if(focus)notice.focus();
      }
      function inspect(next,minRevision) {
        if(arrivalIdentity(next?.identity)&&!sameArrivalIdentity(next.identity,identity)){
          const error=new Error('Your project identity changed. Reload event info.');
          error.status=403;
          throw error;
        }
        if(!sameArrivalIdentity(next?.identity,identity)||!Number.isSafeInteger(next.revision)||
          next.revision<minRevision||!Array.isArray(next.datePolls)||!Array.isArray(next.guests)||!Array.isArray(next.files))
          throw new Error('Could not confirm the latest responses.');
        const latest=next.datePolls.find(row=>row?.id===id);
        if(!latest || !Array.isArray(latest.dates) || !same(latest.dates,dates) || latest.timeZone!==poll.timeZone)
          return {unavailable:'This poll is no longer available with the same dates and time zone. Your draft is still here.'};
        if(!Array.isArray(latest.responses)||typeof latest.closedAt!=='string')
          throw new Error('Could not confirm the latest responses.');
        if(latest.closedAt)return {unavailable:'This poll is closed. Your draft is still here, but cannot be saved unless the organizer reopens it.'};
        return {own:ownChoices(latest)};
      }
      function clearComparison() {
        comparison=null;
        conflicts.hidden=true;
        conflicts.replaceChildren();
      }
      function showSaved(own) {
        conflicts.innerHTML=`<section class="section-gap" aria-label="Your latest saved answers"><h4>Your latest saved answers</h4><ul>${own.map((answer,i)=>`<li>${h(dateLabel(dates[i]))}: ${h(availability[answer]||'No response')}</li>`).join('')}</ul></section>`;
        conflicts.hidden=false;
      }
      function adopt(next,own,merged,text) {
        baseline=own;
        revision=next.revision;
        pending=null;
        retryAllowed=false;
        phase='ready';
        delete form.dataset.pollUnconfirmed;
        fields.forEach((field,index)=>{
          for(const option of field.options)option.defaultSelected=option.value===own[index];
          field.value=merged[index];
        });
        clearComparison();
        show(text,true);
      }
      function mergePreview(next,own) {
        const local=draft(), overlap=[], merged=own.map((saved,i)=>{
          if(local[i]!==baseline[i]&&saved!==baseline[i]&&local[i]!==saved)overlap.push(i);
          return local[i]===baseline[i]?saved:local[i];
        });
        if(!overlap.length){
          adopt(next,own,merged,same(own,merged)
            ? 'Your draft matches the latest saved answers. Nothing was written by this check.'
            : 'Latest answers loaded. Your edits are still here. Review the draft, then choose Save.');
          return;
        }
        phase='compare';
        const shown={next,own,local,merged,overlap};
        comparison=shown;
        conflicts.innerHTML=`<section class="section-gap" aria-label="Conflicting dates">${overlap.map(i=>`<label class="field section-gap">${h(dateLabel(dates[i]))}<select data-poll-choice="${h(dates[i])}"><option value="">Choose which answer to keep</option><option value="saved">Use latest saved: ${h(availability[own[i]]||'No response')}</option><option value="draft">Keep my draft: ${h(availability[local[i]]||'No response')}</option></select></label>`).join('')}<button class="btn btn-secondary section-gap" type="button" data-poll-apply>Apply choices to draft</button></section>`;
        conflicts.hidden=false;
        show('Your saved answer and your draft changed for the same date. Choose which answer to keep for each date. Nothing saves until you choose Save.',true);
        conflicts.querySelector('[data-poll-apply]').addEventListener('click',()=>{
          if(!live()||reading||sending||phase!=='compare'||comparison!==shown)return;
          const current=comparison;
          let latestDraft;
          try{latestDraft=draft();}catch(e){show(e.message,true);return;}
          if(!same(latestDraft,current.local)){mergePreview(current.next,current.own);return;}
          const selectors=[...conflicts.querySelectorAll('[data-poll-choice]')];
          if(selectors.length!==current.overlap.length||selectors.some(control=>!['saved','draft'].includes(control.value))){
            show('Choose an answer for every conflicting date before applying.',true);
            return;
          }
          current.overlap.forEach((index,i)=>{
            if(selectors[i].value==='saved')current.merged[index]=current.own[index];
          });
          adopt(current.next,current.own,current.merged,'Choices applied to your draft. Review them, then choose Save.');
        });
      }
      reviewButton.addEventListener('click',async()=>{
        if(!live()||phase==='ready'||sending||reading)return;
        reading=true;
        const ticket=++loadTicket;
        clearComparison();
        phase=pending?'uncertain':'review';
        show('Checking the latest responses. Nothing will be saved.');
        try {
          const next=await request(undefined,undefined,AbortSignal.timeout(12000));
          if(!live()||ticket!==loadTicket)return;
          const latest=inspect(next,Math.max(revision,state.revision));
          state=next;
          render();
          if(latest.unavailable){retryAllowed=false;show(latest.unavailable,true);return;}
          if(pending) {
            if(next.revision>pending.input.revision&&same(latest.own,pending.values))
              adopt(next,latest.own,draft(),'The latest saved answers match your earlier submission. No change was made by this check.');
            else {
              showSaved(latest.own);
              show('The latest saved answers don’t confirm your earlier submission. Your draft is still here. No change was made by this check.',true);
            }
          } else mergePreview(next,latest.own);
        }catch(e){
          if(!live()||ticket!==loadTicket)return;
          if(accessDenied(e))loadError(e);
          else show('Could not check the latest responses. Your draft is still here.',true);
        }finally{reading=false;}
      });
      async function send(event,retrying=false) {
        event.preventDefault();
        event.stopPropagation();
        if(!live()||reading||sending||(retrying?!pending||!retryAllowed:phase!=='ready'))return;
        let attempt;
        try {
          if(retrying)attempt=pending;
          else {
            const values=draft();
            attempt={values,input:{action:'respondDatePoll',id,answers:dates.flatMap((date,i)=>
              values[i]?[{date,availability:values[i]}]:[]),revision,requestId:crypto.randomUUID()}};
          }
        } catch(e){show(e.message,true);return;}
        sending=true;
        const ticket=++loadTicket;
        await submit(form,event,async()=>{
          try {
            const next=await request(attempt.input,undefined,AbortSignal.timeout(12000));
            if(!live()||ticket!==loadTicket)return;
            const latest=inspect(next,Math.max(attempt.input.revision+1,state.revision));
            state=next;
            render();
            if(latest.unavailable||!same(latest.own,attempt.values)){
              phase='uncertain';
              pending=attempt;
              retryAllowed=false;
              form.dataset.pollUnconfirmed='true';
              if(!latest.unavailable)showSaved(latest.own);
              show(latest.unavailable||'The latest saved answers differ from the submission. Your draft is still here. Review before making any new change.',true);
              return;
            }
            const current=draft();
            if(!same(current,attempt.values)){
              adopt(next,latest.own,current,'The latest saved answers match your earlier submission. Your newer edits are still in the draft.');
              return;
            }
            closeDialog();
            toast(retrying?'The latest saved answers match your submission.':'Your availability was saved.');
          }catch(e){
            if(!live()||ticket!==loadTicket)return;
            if(accessDenied(e))throw e;
            const ambiguous=!e.status||[408,429].includes(e.status)||e.status>=500;
            if(ambiguous||retrying){
              phase='uncertain';
              pending=attempt;
              retryAllowed=allowRetry&&ambiguous;
              form.dataset.pollUnconfirmed='true';
              show('Could not confirm whether your answers saved. Review the latest responses.'+
                (retryAllowed?' You can also retry the original save.':''),true);
            }else if(e.status===409){
              phase='review';
              show('The poll or event info changed. Review the latest responses to keep your draft.',true);
            }else show(e.message,true);
          }
        }).finally(()=>{sending=false;});
      }
      form.addEventListener('submit',event=>send(event));
      retryButton.addEventListener('click',event=>send(event,true));
    }
    function pollCloseDialog(id) {
      const poll=(state.datePolls||[]).find(row=>row.id===id);
      if(!poll||!state.identity.admin)return;
      pollForm(poll.closedAt?'Reopen date poll':'Close date poll',`<h3>${h(poll.title)}</h3><p>${poll.closedAt?'Members will be able to edit their own availability again.':'Members will no longer be able to edit availability in this poll. Saved responses are kept.'} This does not select a date. Agree the date with your team, then update Project settings separately.</p>`,()=>({action:'closeDatePoll',id,closed:!poll.closedAt}),poll.closedAt?'Date poll reopened.':'Date poll closed. Responses kept.');
    }
    function focusArrivalList(id) {
      if(!host?.isConnected)return;
      const row=[...host.querySelectorAll('[data-info-arrival]')].find(button=>button.dataset.infoArrival===id);
      (row||host.querySelector('[data-info-search]'))?.focus();
    }
    function restoreGuestFocus(opener) {
      if (opener?.dataset?.infoGuestScope!==endpoint()||root.GatherAccessLost||tab!=='guests'||!host?.isConnected||isDialogOpen())return false;
      const key=opener.dataset.infoArrival?'infoArrival':'infoGuest', id=opener.dataset[key];
      if(!id)return false;
      const action=key==='infoArrival'?'[data-info-arrival]':'[data-info-guest]';
      const row=[...host.querySelectorAll(action)].find(button=>button.dataset[key]===id);
      const target=row||host.querySelector('[data-info-search]');
      if(!target)return false;
      target.focus();
      return true;
    }
    const arrivalIdentity = identity => typeof identity?.actor==='string' && !!identity.actor && typeof identity.admin==='boolean';
    const sameArrivalIdentity = (a,b) => arrivalIdentity(a) && a.actor===b?.actor && a.admin===b?.admin;
    function arrivalDialog(id,reviewedIntent,review={}) {
      const guest = state.guests.find((g) => g.id === id && !g.archivedAt);
      if (!guest || !arrivalIdentity(state.identity)) return;
      const arrived = !!guest.arrival?.at,
        intent = reviewedIntent ?? !arrived,
        opening = review.opening ?? guest.arrival,
        refreshed = !!review.refreshed,
        alreadyDone = refreshed && arrived===intent,
        replaced = refreshed && !intent && arrived &&
          (guest.arrival?.at!==opening?.at || guest.arrival?.actor!==opening?.actor),
        readOnly = !!review.reason || alreadyDone || replaced,
        revision = state.revision,
        scope = endpoint(), identity = state.identity, target = host,
        allowRetry = !root.GatherMode?.demo,
        requestId = crypto.randomUUID(),
        input = {action:'arrival',id,arrived:intent,revision,requestId};
      let sending=false, reloading=false, needsReview=false, uncertain=false, canRetry=false;
      const details = guestDetails(guest).map(h).join(' · ');
      const sameDetails=state.guests.some(other=>other.id!==id&&!other.archivedAt&&guestNameKey(other)===guestNameKey(guest)&&
        other.type===guest.type&&other.group===guest.group&&(other.email||other.phone)===(guest.email||guest.phone));
      const note = review.reason || (alreadyDone
        ? 'The latest record already matches the change you were reviewing. Nothing was changed by this refresh.'
        : replaced ? 'The arrival record you reviewed was replaced. Close this review and open the current record before deciding whether to clear it.'
        : 'Latest guest record loaded. Review it before confirming.');
      openDialog(
        arrived ? 'Review guest arrival' : 'Record guest arrival',
        `<form id="guestArrivalForm">${refreshed?'<p class="notice" role="status">'+h(note)+'</p>':''}<h3>${h(guest.name)}</h3>${details?`<p class="muted">${details}</p>`:''}${sameDetails?'<p class="notice">More than one guest has these same details. Check with the organizer if you can’t tell the records apart.</p>':''}<p class="muted">RSVP response: ${h(guest.attendance === 'unknown' ? 'Not recorded' : guest.attendance)}</p>${arrived ? `<p>Arrival recorded by ${h(guest.arrival.name)} · ${h(new Date(guest.arrival.at).toLocaleString())}</p>` : '<p>No arrival recorded. No arrival time is inferred from an RSVP.</p>'}<p class="notice">${readOnly ? 'This review is read-only.' : arrived ? 'Clear this record if the arrival was recorded by mistake. This does not record a departure.' : 'Only record an arrival you have confirmed. This uses your signed-in project identity.'} RSVP response, task status and project access stay unchanged. Visible to the project team.</p><div class="form-actions"><button class="btn ${arrived ? 'btn-secondary' : 'btn-primary'}" type="submit"${readOnly?' hidden':''}>${arrived ? 'Clear arrival record' : 'Confirm arrival'}</button><button class="text-button" type="button" data-arrival-reload>Review latest record</button><button class="btn btn-secondary" type="button" data-arrival-retry hidden>Retry same change</button></div></form>`,
        '', false, 'info',refreshed,
      );
      const form = document.getElementById('guestArrivalForm');
      const confirm=form.querySelector('button[type="submit"]');
      const reload=form.querySelector('[data-arrival-reload]');
      const retry=form.querySelector('[data-arrival-retry]');
      if(readOnly&&confirm)confirm.hidden=true;
      const live = () => host===target && target?.isConnected && scope===endpoint() && !root.GatherAccessLost &&
        sameArrivalIdentity(state?.identity,identity) && document.getElementById('guestArrivalForm')===form;
      function inspect(next,minRevision) {
        if (arrivalIdentity(next?.identity) && !sameArrivalIdentity(next.identity,identity)) {
          const changed = new Error('Your project identity changed. Reload the guest list.');
          changed.status=403;
          throw changed;
        }
        if (!sameArrivalIdentity(next?.identity,identity) || !Number.isSafeInteger(next.revision) ||
          next.revision<minRevision || !Array.isArray(next.guests) || !Array.isArray(next.files))
          throw new Error('Could not confirm the latest guest record.');
        const latest=next.guests.find(g=>g?.id===id&&!g.archivedAt);
        if(latest?.arrival!=null&&(typeof latest.arrival.at!=='string'||!Number.isFinite(Date.parse(latest.arrival.at))))
          throw new Error('Could not confirm the latest guest record.');
        return latest;
      }
      function showLatest(next,latest,reason) {
        state=next;
        render();
        if (!latest) {
          closeDialog();
          focusArrivalList(id);
          toast('This guest is no longer on the active guest list.');
          return;
        }
        arrivalDialog(id,intent,{refreshed:true,opening,reason});
      }
      async function sendArrival(event, retrying=false) {
        if (!live()||sending||reloading||readOnly||(retrying?!uncertain||!canRetry:needsReview||uncertain)) {
          event.preventDefault();event.stopPropagation();return;
        }
        sending=true;
        await submit(form,event,async()=>{
          const ticket=++loadTicket;
          try {
            const next=await request(input,undefined,AbortSignal.timeout(12000));
            if(!live()||ticket!==loadTicket)return;
            const latest=inspect(next,Math.max(revision+1,state.revision));
            if (!latest || (intent ? !latest.arrival?.at : latest.arrival!==null)) {
              showLatest(next,latest,'The latest record does not confirm the requested change. Close this review to make any new correction.');
              return;
            }
            state=next;
            render();
            closeDialog();
            focusArrivalList(id);
            toast(intent ? (retrying?'The latest list shows an arrival record. RSVP response unchanged.':'Arrival recorded. RSVP response unchanged.')
              : (retrying?'The latest list shows no arrival record. RSVP response unchanged.':'Arrival record cleared. RSVP response unchanged.'));
          } catch(e) {
            if(!live()||ticket!==loadTicket)return;
            if(accessDenied(e))throw e;
            const ambiguous=!e.status||[408,429].includes(e.status)||e.status>=500;
            if(ambiguous||retrying){
              uncertain=true;
              canRetry=allowRetry&&ambiguous;
              retry.hidden=!canRetry;
              error(form,new Error('Could not confirm whether the original change saved. Review the latest record.'+
                (canRetry?' You can also retry the same change.':'')));
            } else if(e.status===409){
              needsReview=true;
              error(form,new Error('The guest list changed. Review the latest record before saving.'));
            } else throw e;
          }
        }).finally(()=>{sending=false;});
        if((needsReview||uncertain)&&live()){
          if(confirm)confirm.disabled=true;
          reload.focus();
        }
      }
      form.addEventListener('submit',event=>sendArrival(event));
      retry.addEventListener('click',event=>sendArrival(event,true));
      reload.addEventListener('click', async () => {
        if(!live()||sending||form.dataset.saving||reloading)return;
        reloading=true;
        reload.setAttribute('aria-disabled','true');
        const ticket=++loadTicket;
        try {
          const next=await request(undefined,undefined,AbortSignal.timeout(12000));
          if(!live()||ticket!==loadTicket)return;
          const latest=inspect(next,Math.max(revision,state.revision));
          showLatest(next,latest,uncertain
            ? 'The latest record is shown below. This check cannot confirm whether the original change saved. No change was made by this check.'
            : readOnly ? 'This review cannot make a new change. Close it and reopen the current guest record if a correction is needed.' : '');
        }catch(e){
          if(!live()||ticket!==loadTicket)return;
          if(accessDenied(e))loadError(e);
          else error(form,e);
        }finally{
          reloading=false;
          if(live())reload.removeAttribute('aria-disabled');
        }
      });
    }
    function guestDialog(id) {
      const guest = state.guests.find((g) => g.id === id),
        value = guest || {
          name: '',
          email: '',
          phone: '',
          type: 'attendee',
          group: '',
          attendance: 'unknown',
          notes: '',
        };
      const revision = state.revision,
        requestId = crypto.randomUUID(),
        inactive = !!guest?.archivedAt;
      openDialog(
        guest ? 'Guest details' : 'Add guest',
        `<form id="guestInfoForm"><div class="form-grid">${[
          ['name', 'Name', 120],
          ['email', 'Email', 254],
          ['phone', 'Phone', 40],
          ['group', 'Group', 80],
        ]
          .map(
            ([field, label, max]) =>
              `<label class="field">${label}<input name="${field}" maxlength="${max}" ${field === 'name' ? 'required' : ''} ${field === 'email' ? 'type="email"' : ''} ${inactive ? 'disabled' : ''} value="${h(value[field])}"></label>`,
          )
          .join(
            '',
          )}<label class="field">Type<select name="type" ${inactive ? 'disabled' : ''}>${opts(G.types, value.type)}</select></label><label class="field">RSVP response<select name="attendance" ${inactive ? 'disabled' : ''}>${opts(G.attendance, value.attendance)}</select></label><label class="field full-width">Notes<textarea name="notes" rows="3" maxlength="500" ${inactive ? 'disabled' : ''}>${h(value.notes)}</textarea><small>Visible to the project team.</small></label></div>${guest ? '<p class="muted">Updated by ' + stamp(guest) + '</p>' : ''}<div class="form-actions">${!inactive ? '<button class="btn btn-primary" type="submit">Save guest</button>' : ''}${guest && state.identity.admin ? '<button class="text-button" type="button" data-info-archive-guest="' + h(guest.id) + '">' + (inactive ? 'Restore guest' : 'Archive guest') + '</button>' : ''}</div></form>`,
        '',
        false,
        'info',
      );
      const form = document.getElementById('guestInfoForm');
      form.addEventListener('submit', (event) => {
        const data = Object.fromEntries(new FormData(form));
        submit(form, event, () =>
          save({
            action: guest ? 'edit' : 'add',
            ...(guest ? { id: guest.id } : {}),
            guest: data,
            revision,
            requestId,
          }),
        );
      });
      form
        .querySelector('[data-info-archive-guest]')
        ?.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          submit(form, event, () =>
            save({
              action: 'archiveGuest',
              id: guest.id,
              archived: !inactive,
              revision,
              requestId,
            }),
          );
        });
    }
    function importDialog() {
      const revision = state.revision,
        requestId = crypto.randomUUID();
      let csv = '',
        filename = '',
        preview = null;
      openDialog(
        'Import guest list',
        '<form id="guestImportForm"><label class="field">CSV file<input type="file" accept=".csv,text/csv" required name="csv"></label><p class="muted">Up to 100 guests / 40 KB. Existing emails are skipped, never overwritten.</p><button type="button" class="text-button" data-csv-template>Download template</button><div data-import-preview class="section-gap" aria-live="polite"></div><div class="form-actions"><button class="btn btn-primary" type="submit" disabled>Import guests</button></div></form>',
        '',
        true,
        'info',
      );
      const form = document.getElementById('guestImportForm'),
        box = form.querySelector('[data-import-preview]'),
        button = form.querySelector('[type=submit]');
      let selection = 0;
      form.elements.csv.addEventListener('change', async () => {
        const ticket = ++selection;
        preview = null;
        csv = '';
        button.disabled = true;
        box.innerHTML = '';
        const file = form.elements.csv.files[0];
        if (!file) return;
        try {
          if (file.size > 40000) throw new Error('Use a CSV up to 40 KB.');
          const raw = await file.text();
          const result = await request({
            action: 'preview',
            csv: raw,
            revision,
          });
          if (ticket !== selection || !form.isConnected) return;
          csv = raw;
          filename = file.name.slice(0, 120);
          preview = result;
          box.innerHTML = `<p><strong>${result.added} to add</strong> · ${result.duplicates} duplicate emails · ${result.invalid} invalid rows</p><div class="info-table-wrap"><table class="info-table"><thead><tr><th>Row</th><th>Guest</th><th>Result</th></tr></thead><tbody>${result.rows.map((row) => `<tr><td>${row.line}</td><td>${h(row.guest?.name || '—')}<span>${h(row.guest?.email || '')}</span></td><td>${h(row.message || 'Add guest')}</td></tr>`).join('')}</tbody></table></div>`;
          button.disabled = !!result.invalid || !result.added;
        } catch (e) {
          if (ticket === selection)
            box.innerHTML =
              '<p class="form-error" role="alert">' + h(e.message) + '</p>';
        }
      });
      form
        .querySelector('[data-csv-template]')
        .addEventListener('click', () => {
          const url = URL.createObjectURL(
            new Blob(['Name,Email,Phone,Type,Group,Attendance,Notes\r\n'], {
              type: 'text/csv',
            }),
          );
          const link = document.createElement('a');
          link.href = url;
          link.download = 'weft-guest-template.csv';
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
      form.addEventListener('submit', (event) =>
        submit(form, event, async () => {
          if (!preview || preview.invalid || !preview.added)
            throw new Error('Preview a valid guest list first.');
          await save({ action: 'import', csv, filename, revision, requestId });
        }),
      );
    }
    function uploadDialog() {
      if (state?.uploadsAvailable !== true) {
        toast('File uploads are unavailable.');
        return;
      }
      const revision = state.revision,
        requestId = crypto.randomUUID();
      openDialog(
        'Upload project file',
        '<form id="projectUploadForm"><label class="field">File<input name="file" type="file" accept=".pdf,.txt,.csv,.png,.jpg,.jpeg,.docx,.xlsx" required></label><p class="muted">Up to 4 MB. PDF, text, CSV, images, Word or Excel.</p><p class="notice">Only upload information the project team may access. Files are not malware-scanned.</p><div class="form-actions"><button class="btn btn-primary" type="submit">Upload file</button></div></form>',
        '',
        false,
        'info',
      );
      const form = document.getElementById('projectUploadForm');
      form.addEventListener('submit', (event) => {
        const file = form.elements.file.files[0];
        submit(form, event, async () => {
          if (!file || !file.size || file.size > 4 * 1024 * 1024)
            throw new Error('Choose a non-empty file up to 4 MB.');
          const data = new FormData();
          data.set('file', file);
          data.set('revision', revision);
          data.set('requestId', requestId);
          ++loadTicket;
          state = await request(data, { upload: '1' });
          ++loadTicket;
          render();
          closeDialog();
          toast('File uploaded.');
        });
      });
    }
    function fileArchive(id) {
      const file = state.files.find((f) => f.id === id),
        revision = state.revision,
        requestId = crypto.randomUUID();
      openDialog(
        archived ? 'Restore file' : 'Archive file',
        `<form id="archiveFileForm"><p>${h(file.name)}</p><p class="muted">Archived files remain recoverable and count toward storage.</p><div class="form-actions"><button type="submit" class="btn btn-primary">${archived ? 'Restore' : 'Archive'}</button></div></form>`,
        '',
        false,
        'info',
      );
      const form = document.getElementById('archiveFileForm');
      form.addEventListener('submit', (event) =>
        submit(form, event, () =>
          save({
            action: 'archiveFile',
            id,
            archived: !archived,
            revision,
            requestId,
          }),
        ),
      );
    }
    function mount(element) {
      host = element;
      if (!host) return;
      clearInterval(timer);
      if (state) render();
      load();
      host.addEventListener('click', (event) => {
        const el = event.target.closest('button');
        if (!el) return;
        if (el.hasAttribute('data-info-refresh')) load();
        if (el.hasAttribute('data-info-clear-filters')&&tab==='guests'&&state) {
          query=type=arrival='';
          const search=host.querySelector('[data-info-search]');
          if(search){search.value='';search.focus();}
          for(const key of ['[data-info-type]','[data-info-arrival-filter]']){
            const control=host.querySelector(key);
            if(control)control.value='';
          }
          updateGuestResults();
        }
        if (el.dataset.infoTab) {
          tab = el.dataset.infoTab;
          archived = false;
          render();
        }
        if (el.hasAttribute('data-info-add')) guestDialog();
        if (el.hasAttribute('data-info-edit-notes')) notesDialog();
        if (el.dataset.infoGuest || el.dataset.infoArrival) {
          // Pointer clicks do not focus buttons in every browser. Give the
          // dialog the exact opener, even for two guests with the same name.
          el.focus?.({preventScroll:true});
          if(el.dataset.infoGuest)guestDialog(el.dataset.infoGuest);
          else arrivalDialog(el.dataset.infoArrival);
        }
        if (el.hasAttribute('data-info-import')) importDialog();
        if (el.hasAttribute('data-info-upload')) uploadDialog();
        if (el.dataset.infoArchiveFile) fileArchive(el.dataset.infoArchiveFile);
        if (el.hasAttribute('data-info-new-poll')) newPollDialog();
        if (el.dataset.infoPollVote) pollVoteDialog(el.dataset.infoPollVote);
        if (el.dataset.infoPollClose) pollCloseDialog(el.dataset.infoPollClose);
      });
      host.addEventListener('input', (event) => {
        if (event.target.hasAttribute('data-info-search')) {
          query = event.target.value;
          updateGuestResults();
        }
      });
      host.addEventListener('change', (event) => {
        if (event.target.hasAttribute('data-info-type')) {
          type = event.target.value;
          updateGuestResults();
        }
        if (event.target.hasAttribute('data-info-arrival-filter')) {
          arrival = event.target.value;
          updateGuestResults();
        }
        if (event.target.hasAttribute('data-info-archived')) {
          archived = event.target.checked;
          render();
        }
      });
      timer = setInterval(() => {
        if (!host?.isConnected) {
          clearInterval(timer);
          return;
        }
        if (!document.hidden && !isDialogOpen()) load(true);
      }, 10000);
    }
    return { markup, mount, restoreGuestFocus };
  }
  root.GatherInfoUI = { create };
})(window);
