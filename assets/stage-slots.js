/*
 * Bust a Groove 2 (PS1) stage camera slot map, role descriptions, and scale lookup.
 *
 * Maps stage kind (0..11) and camera slot index to StageEditorModel slot rules,
 * editor-facing role metadata, and per-shot scale factors from SLUS_011.59.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BAG2StageSlots = api;
})(globalThis, function () {
  'use strict';

  const EXE_RAM_BASE = 0x80010000;
  const EXE_HEADER_BYTES = 0x800;
  const EXTRA_KIND_BASE = 1000;
  const DEFAULT_SCALE = 256;
  const MAX_VALID_SCALE = 0x1000;
  const SCALE_TABLE_ENTRIES = 27;

  const SCALE_TABLE_ADDR = Object.freeze({
    0: 0x8004f324,
    3: 0x8004f35c,
    7: 0x8004f394
  });

  const DURATION_KEYS = Object.freeze({ type: 'keys', ticksPerKey: 4 });
  const DURATION_SCORE = Object.freeze({ type: 'score' });
  const DURATION_LONG_SOLO = Object.freeze({ type: 'beats', beats: 16 });
  const DURATION_SHORT_SOLO = Object.freeze({ type: 'beats', beats: 8 });

  function cloneDuration(d) {
    return d === null ? null : Object.assign({}, d);
  }

  function rulesForKind(kind, count) {
    if (Number.isInteger(kind) && kind >= EXTRA_KIND_BASE) {
      if (count === 28) {
        return [
          { from: 0, to: 0, group: 'Opening', name: 'Opening' },
          { from: 1, to: 21, group: 'Dance', name: 'Dance or solo' },
          { from: 22, to: 27, group: 'Result', name: 'Result' }
        ];
      }
      return [
        { from: 0, to: 0, group: 'Opening', name: 'Opening' }
      ];
    }
    // Kind 12 is the credits scene: no match is danced there and its shots have their own layout.
    if (!Number.isInteger(kind) || kind < 0 || kind > 11) {
      return [];
    }

    if (kind === 11) {
      // Robo-Z Gold's stage: one dancer rides the helicopter, Gold is the giant (picker 800174A0..80017698).
      return [
        { from: 1, to: 3, group: 'Long solo', name: 'Helicopter solo' },
        { from: 4, to: 6, group: 'Result', name: 'Other dancer' },
        { from: 7, to: 9, group: 'Result', name: 'Winner' },
        { from: 10, to: 13, group: 'Long solo', name: 'Robo-Z Gold solo' },
        { from: 16, to: 18, group: 'Dance', name: 'Dance' }
      ];
    }

    if (kind === 5) {
      return [
        { from: 0, to: 0, group: 'Opening', name: 'Opening' },
        { from: 1, to: 3, group: 'Dance', name: 'Dance' },
        { from: 4, to: 10, group: 'Long solo', name: 'Long solo' },
        { from: 11, to: 12, group: 'Result', name: 'Other dancer' },
        { from: 13, to: 14, group: 'Result', name: 'Winner' },
        { from: 15, to: 17, group: 'Event', name: 'Event' }
      ];
    }

    if (kind === 0) {
      const rules = [
        { from: 0, to: 0, group: 'Opening', name: 'Opening' },
        { from: 1, to: 3, group: 'Dance', name: 'Dance' },
        { from: 4, to: 8, group: 'Long solo', name: 'Long solo' },
        { from: 9, to: 9, group: 'Other', name: 'Not used by the game' },
        { from: 10, to: 10, group: 'Long solo', name: 'Long solo 6' },
        { from: 11, to: 11, group: 'Long solo', name: 'Long solo 7' },
        { from: 12, to: 12, group: 'Long solo', name: 'Long solo 8' },
        { from: 13, to: 13, group: 'Long solo', name: 'Long solo 9' },
        { from: 14, to: 14, group: 'Long solo', name: 'Long solo 10' },
        { from: 15, to: 20, group: 'Short solo', name: 'Short solo' },
        { from: 21, to: 23, group: 'Result', name: 'Other dancer' },
        { from: 24, to: 26, group: 'Result', name: 'Winner' }
      ];
      if (count > 27) {
        rules.push({ from: 27, to: count - 1, group: 'Event', name: 'Event' });
      }
      return rules;
    }

    if (kind === 3) {
      const rules = [
        { from: 0, to: 0, group: 'Opening', name: 'Opening' },
        { from: 1, to: 3, group: 'Dance', name: 'Dance' },
        { from: 4, to: 11, group: 'Long solo', name: 'Long solo' },
        { from: 12, to: 12, group: 'Other', name: 'Not used by the game' },
        { from: 13, to: 13, group: 'Other', name: 'Not used by the game' },
        { from: 14, to: 14, group: 'Other', name: 'Not used by the game' },
        { from: 15, to: 19, group: 'Short solo', name: 'Short solo' },
        { from: 20, to: 20, group: 'Other', name: 'Not used by the game' },
        { from: 21, to: 23, group: 'Result', name: 'Other dancer' },
        { from: 24, to: 26, group: 'Result', name: 'Winner' }
      ];
      if (count > 27) {
        rules.push({ from: 27, to: count - 1, group: 'Event', name: 'Event' });
      }
      return rules;
    }

    // Kinds 1, 2, 4, 6, 7, 8, 9, 10
    const rules = [
      { from: 0, to: 0, group: 'Opening', name: 'Opening' },
      { from: 1, to: 3, group: 'Dance', name: 'Dance' },
      { from: 4, to: 14, group: 'Long solo', name: 'Long solo' },
      { from: 15, to: 20, group: 'Short solo', name: 'Short solo' },
      { from: 21, to: 23, group: 'Result', name: 'Other dancer' },
      { from: 24, to: 26, group: 'Result', name: 'Winner' }
    ];
    if (count > 27) {
      rules.push({ from: 27, to: count - 1, group: 'Event', name: 'Event' });
    }
    return rules;
  }

  function slotNames(kind, count) {
    if (!Number.isInteger(count) || count <= 0) {
      return [];
    }
    const raw = rulesForKind(kind, count);
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const r = raw[i];
      if (r.from >= count) continue;
      const to = r.to >= count ? count - 1 : r.to;
      if (to < r.from) continue;
      out.push({ from: r.from, to, group: r.group, name: r.name });
    }
    return out;
  }

  function about(kind, slot, count, keyCount) {
    const unknown = {
      group: 'Other',
      use: 'Role is not known for this slot.',
      follows: false,
      duration: null
    };

    if (!Number.isInteger(kind) || kind < 0 || (kind > 11 && kind < EXTRA_KIND_BASE)) {
      return unknown;
    }
    if (!Number.isInteger(slot) || slot < 0) {
      return unknown;
    }
    if (count !== undefined && count !== null) {
      if (!Number.isInteger(count) || slot >= count) {
        return unknown;
      }
    }

    if (kind >= EXTRA_KIND_BASE) {
      if (slot === 0) {
        return {
          group: 'Opening',
          use: 'Plays before the dance starts.',
          follows: false,
          duration: cloneDuration(DURATION_KEYS)
        };
      }
      if (count === 28) {
        if (slot >= 1 && slot <= 21) {
          return {
            group: 'Dance',
            use: keyCount === 1
              ? 'This stage does not play this shot.'
              : "Used by the first game's camera for dances and solos.",
            follows: false,
            duration: null
          };
        }
        if (slot >= 22 && slot <= 27) {
          return {
            group: 'Result',
            use: "Shown briefly at the end of the match, between the first game's own result shots.",
            follows: false,
            duration: cloneDuration(DURATION_KEYS)
          };
        }
      }
      return unknown;
    }

    if (kind === 11) {
      if (slot >= 1 && slot <= 3) {
        return {
          group: 'Long solo',
          use: 'Plays during long and short solos of the dancer in the helicopter.',
          follows: false,
          duration: cloneDuration(DURATION_LONG_SOLO)
        };
      }
      if (slot >= 10 && slot <= 13) {
        return {
          group: 'Long solo',
          use: 'Plays during long and short solos of Robo-Z Gold. In the game the camera also moves up and down with Robo-Z Gold, which is not shown here.' +
            (slot === 11 ? ' Also shown when Robo-Z Gold wins.' : ''),
          follows: false,
          duration: cloneDuration(DURATION_LONG_SOLO)
        };
      }
      if (slot >= 16 && slot <= 18) {
        return {
          group: 'Dance',
          use: 'The camera moves along this path with the score.',
          follows: false,
          duration: cloneDuration(DURATION_SCORE)
        };
      }
      if (slot >= 4 && slot <= 6) {
        return {
          group: 'Result',
          use: 'Shows the other dancer at the end of the match.',
          follows: false,
          duration: cloneDuration(DURATION_KEYS)
        };
      }
      if (slot >= 7 && slot <= 9) {
        return {
          group: 'Result',
          use: 'Shows the winning dancer at the end of the match.',
          follows: false,
          duration: cloneDuration(DURATION_KEYS)
        };
      }
      return unknown;
    }

    if (slot === 0) {
      return {
        group: 'Opening',
        use: 'Plays before the dance starts.',
        follows: false,
        duration: cloneDuration(DURATION_KEYS)
      };
    }

    if (slot >= 1 && slot <= 3) {
      return {
        group: 'Dance',
        use: 'The camera moves along this path with the score.',
        follows: false,
        duration: cloneDuration(DURATION_SCORE)
      };
    }

    if (kind === 5) {
      if (slot >= 4 && slot <= 10) {
        return {
          group: 'Long solo',
          use: 'Follows the dancer during long and short solos.',
          follows: true,
          duration: cloneDuration(DURATION_LONG_SOLO)
        };
      }
      if (slot >= 11 && slot <= 12) {
        return {
          group: 'Result',
          use: 'Follows the other dancer at the end of the match.',
          follows: true,
          duration: cloneDuration(DURATION_KEYS)
        };
      }
      if (slot >= 13 && slot <= 14) {
        return {
          group: 'Result',
          use: 'Turns to the winning dancer at the end of the match; the camera itself stays on its path.',
          follows: 'target',
          duration: cloneDuration(DURATION_KEYS)
        };
      }
      if (slot >= 15 && slot <= 17) {
        return {
          group: 'Event',
          use: 'Plays during a stage event.',
          follows: false,
          duration: null
        };
      }
      return unknown;
    }

    if (kind === 0 && slot === 9) {
      return {
        group: 'Other',
        use: 'Not used by the game.',
        follows: false,
        duration: null
      };
    }

    if (kind === 3 && ((slot >= 12 && slot <= 14) || slot === 20)) {
      return {
        group: 'Other',
        use: 'Not used by the game.',
        follows: false,
        duration: null
      };
    }

    if (
      (kind === 0 && ((slot >= 4 && slot <= 8) || (slot >= 10 && slot <= 14))) ||
      (kind === 3 && slot >= 4 && slot <= 11) ||
      (kind !== 0 && kind !== 3 && slot >= 4 && slot <= 14)
    ) {
      return {
        group: 'Long solo',
        use: 'Follows the dancer during a long solo.',
        follows: true,
        duration: cloneDuration(DURATION_LONG_SOLO)
      };
    }

    if ((kind === 3 && slot >= 15 && slot <= 19) || (kind !== 3 && slot >= 15 && slot <= 20)) {
      return {
        group: 'Short solo',
        use: 'Follows the dancer during a short solo.',
        follows: true,
        duration: cloneDuration(DURATION_SHORT_SOLO)
      };
    }

    if (slot >= 21 && slot <= 23) {
      return {
        group: 'Result',
        use: 'Follows the other dancer at the end of the match.',
        follows: true,
        duration: cloneDuration(DURATION_KEYS)
      };
    }

    if (slot >= 24 && slot <= 26) {
      return {
        group: 'Result',
        use: 'Follows the winning dancer at the end of the match.',
        follows: true,
        duration: cloneDuration(DURATION_KEYS)
      };
    }

    if (slot >= 27) {
      return {
        group: 'Event',
        use: 'Plays during a stage event.',
        follows: false,
        duration: null
      };
    }

    return unknown;
  }

  function scale(exe, kind, slot) {
    if (!Number.isInteger(slot) || slot < 4 || slot >= SCALE_TABLE_ENTRIES) {
      return DEFAULT_SCALE;
    }
    const addr = SCALE_TABLE_ADDR[kind];
    if (addr === undefined) {
      return DEFAULT_SCALE;
    }
    if (!(exe instanceof Uint8Array)) {
      return DEFAULT_SCALE;
    }
    const offset = addr - EXE_RAM_BASE + EXE_HEADER_BYTES + slot * 2;
    if (offset < 0 || offset + 2 > exe.length) {
      return DEFAULT_SCALE;
    }
    const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
    const value = view.getUint16(offset, true);
    if (value === 0 || value > MAX_VALID_SCALE) {
      return DEFAULT_SCALE;
    }
    return value;
  }

  return {
    EXTRA_KIND_BASE,
    slotNames,
    about,
    scale
  };
});
