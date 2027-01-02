/* Play tab: choose the song to practise with.
   Songs come from "Test this song" on the song pages, the builder's queue, a song file or the opened
   disc. SongPracticeSource finds them, SongPracticeLoad turns the chosen one into sound and chart. */
(function (root) {
  'use strict';

  const HTML = `
    <label class="practice-wide">Song <select id="practiceSong"></select></label>
    <label>Play as <select id="practiceSide"><option value="1">Player 1</option><option value="2">Player 2</option></select></label>
    <label>Start at bar <input id="practiceStartBar" type="number" min="1" max="999" step="1" value="1"></label>
    <div class="actions practice-wide">
      <label class="file-button">Open a song file (.zip)<input id="practiceSongFile" type="file" accept=".zip"></label>
      <button type="button" id="practiceDiscSongs" hidden>Show the songs of my disc</button>
    </div>
    <p class="practice-note practice-wide" id="practiceSongNote" role="status" hidden></p>`;

  function mount(box, { host, onChange }) {
    const Source = root.SongPracticeSource, Load = root.SongPracticeLoad;
    box.innerHTML = HTML;
    const $ = id => box.querySelector(`#practice${id}`);
    const select = $('Song'), side = $('Side'), startBar = $('StartBar'), discButton = $('DiscSongs');
    const loader = Load.createLoader();
    let disc = null, discFile = null, discCount = 0, test = null, file = null, choices = [], version = 0;

    function note(text) {
      $('SongNote').textContent = text;
      $('SongNote').hidden = !text;
    }

    const discVersion = () => (host.exe && root.SongDisc.isCeExe(host.exe) ? 'bag2ce' : 'bag2us');

    async function sameVersion(file) {
      try {
        const { kind } = await Source.openDisc(file);
        return (kind === 'ce') === (discVersion() === 'bag2ce');
      } catch { return false; }
    }

    // The disc chosen on this page, else the remembered one. The browser may want a click first.
    async function findDiscFile(ask) {
      if (host.disc) return { file: host.disc };
      if (!host.exe) return { file: null };
      // A disc opened on another tool page of this window, when it is the version shown here.
      const open = root.GameFile?.openDisc?.();
      if (open && (open === discFile || await sameVersion(open))) return { file: open };
      if (!root.RememberedFiles?.supported()) return { file: null };
      const found = await root.RememberedFiles.open(discVersion(), { ask });
      return { file: found.state === 'ready' ? found.file : null, click: found.state === 'needs-click' };
    }

    // Song Charts can hand over the chart of any Community Edition track, also one without a stage of
    // its own. The track number is enough to find its sound, so such a track counts as a song here.
    function withTestTrack() {
      if (disc?.kind !== 'ce' || !test || test.bytes) return disc;
      const { song, title, chart } = test.data;
      if (disc.songs.some(entry => entry.song === song)) return disc;
      return { ...disc, songs: [...disc.songs, { song, track: song, title, chart }] };
    }

    async function refresh({ ask = false, prefer = null } = {}) {
      const mine = ++version;
      let text = '', click = false;
      try {
        const found = await findDiscFile(ask);
        click = !!found.click;
        if (found.file !== discFile || (found.file && !disc)) {
          const opened = found.file ? await Source.openDisc(found.file) : null;
          if (mine !== version) return;
          disc = opened;
          discFile = found.file;
          discCount++;
        }
      } catch (error) {
        if (mine !== version) return;
        disc = discFile = null;
        text = error.message;
      }
      let queue = [];
      try { queue = root.BuildQueue ? await root.BuildQueue.list() : []; } catch { /* no browser storage */ }
      if (mine !== version) return;

      const playable = withTestTrack();
      choices = Source.listChoices({ disc: playable, queue, test });
      // The added track is already listed as the song to test.
      if (playable !== disc) choices = choices.filter(choice => choice.key !== `disc:${test.data.song}`);
      if (file) choices.unshift({ key: file.key, group: 'Song file', title: file.title });
      const before = prefer ?? select.value;
      select.replaceChildren();
      const groups = new Map();
      for (const { key, group, title } of choices) {
        if (!groups.has(group)) {
          const element = document.createElement('optgroup');
          element.label = group;
          groups.set(group, element);
          select.append(element);
        }
        groups.get(group).append(new Option(title, key));
      }
      if (choices.some(choice => choice.key === before)) select.value = before;
      discButton.hidden = !click;
      if (!text && test && !test.bytes && !choices.some(choice => choice.key === `test:${test.stamp}`)) {
        text = 'This chart belongs to a song on your disc. Choose the game disc (.bin) above to hear it.';
      } else if (!text && !choices.length && !click) {
        text = 'Open a song file, or choose your game disc (.bin) above to play its songs.';
      }
      note(text);
      onChange();
    }

    // A song handed over by Song Audio or Song Charts. True when there was a new one.
    async function takeTest() {
      const record = await Source.handoff.take();
      if (!record) return false;
      test = record;
      startBar.value = 1;
      await refresh({ prefer: `test:${record.stamp}` });
      return true;
    }

    async function openFile(picked) {
      const mine = ++version;
      try {
        const bytes = new Uint8Array(await picked.arrayBuffer());
        const { manifest } = root.SongExport.readPackage(bytes);
        if (mine !== version) return;
        file = { key: `file:${mine}`, title: manifest.title || picked.name, bytes };
        startBar.value = 1;
        await refresh({ prefer: file.key });
      } catch (error) {
        note(`${picked.name} is not a song file from Song Audio or Song Charts: ${error.message}`);
      }
    }

    function load(onProgress) {
      const choice = choices.find(entry => entry.key === select.value);
      if (!choice) return Promise.reject(new Error('Choose a song first.'));
      // Song numbers repeat between discs, so the loader's key also names the disc.
      const key = choice.group === 'Song file' ? choice.key : `${discCount}/${choice.key}`;
      return loader.load(key, options => (choice.group === 'Song file'
        ? Load.fromPackage(file.bytes, { ...options, onProgress })
        : Source.makeSong(choice, withTestTrack(), { ...options, onProgress })));
    }

    select.addEventListener('change', onChange);
    side.addEventListener('change', onChange);
    startBar.addEventListener('change', onChange);
    discButton.addEventListener('click', () => refresh({ ask: true }));
    $('SongFile').addEventListener('change', event => {
      const picked = event.target.files[0];
      event.target.value = '';
      if (picked) openFile(picked);
    });

    return {
      refresh, takeTest, load, note,
      get hasSong() { return !!select.value; },
      get side() { return Number(side.value); },
      startBar(chart) {
        const last = Math.max(0, Math.ceil(chart.beats / 4) - 1);
        const bar = Math.max(0, Math.min(last, Math.floor(Number(startBar.value) || 1) - 1));
        startBar.value = bar + 1;
        return bar;
      }
    };
  }

  root.SongPracticePicker = { mount };
})(window);
