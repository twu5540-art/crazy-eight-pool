// Local Game Transport (shares the exact same interface as M2 WsTransport!)
// Drives pure JS engine at deterministic 60Hz fixed timestep & paces AI strictly behind PresentationQueue.
import { CONST } from '../../engine/constants.js';
import { applyCommand, createGame, stepSimulationTick } from '../../engine/engine.js';
import { redactStateForViewer } from '../../engine/redact.js';
import { computeNextAiAction } from '../../engine/ai.js';

export function createLocalTransport({ presentationQueue, onState, onEvents, onAiAimPreview, onPrivacyCurtain }) {
  let rawState = null;
  let mode = 'pve';
  let revealAiTraps = false;
  let privacyCurtain = false;
  let simAccumulator = 0;
  let aiDelay = 0;
  let aiCardsThisStep = 0;
  let pendingAiShot = null;
  let aiAimTimer = 0;

  function getViewerSide() {
    if (!rawState) return 'p1';
    return mode === 'pvp' ? rawState.turn : 'p1';
  }

  function pushSnapshot() {
    if (!rawState) return;
    const view = redactStateForViewer(rawState, getViewerSide(), {
      revealAiTraps,
      hideAllForCurtain: privacyCurtain,
    });
    view.privacyCurtain = privacyCurtain;
    view.localSide = getViewerSide();
    onState(view, rawState);
  }

  function handleEngineEvents(events) {
    if (!events || events.length === 0) return;
    onEvents(events, rawState);

    for (const ev of events) {
      if (ev.type === 'turn_started' && mode === 'pvp' && !ev.isFirstTurn) {
        privacyCurtain = true;
        if (onPrivacyCurtain) onPrivacyCurtain(rawState, ev);
      }
    }
  }

  return {
    startNewGame(nextMode = 'pve', seed = Date.now() >>> 0) {
      mode = nextMode;
      privacyCurtain = false;
      simAccumulator = 0;
      aiDelay = 0.65;
      aiCardsThisStep = 0;
      pendingAiShot = null;
      aiAimTimer = 0;
      if (onAiAimPreview) onAiAimPreview(null);
      if (presentationQueue) presentationQueue.clear();

      const created = createGame({ mode: nextMode, seed });
      rawState = created.state;
      handleEngineEvents(created.events);
      pushSnapshot();
    },

    setRevealAiTraps(val) {
      revealAiTraps = !!val;
      pushSnapshot();
    },

    dismissPrivacyCurtain() {
      privacyCurtain = false;
      pushSnapshot();
    },

    getStateView() {
      if (!rawState) return null;
      const view = redactStateForViewer(rawState, getViewerSide(), {
        revealAiTraps,
        hideAllForCurtain: privacyCurtain,
      });
      view.privacyCurtain = privacyCurtain;
      view.localSide = getViewerSide();
      return view;
    },

    getRawState() {
      return rawState;
    },

    isHumanTurn() {
      if (!rawState || privacyCurtain) return false;
      return mode === 'pvp' || rawState.turn === 'p1';
    },

    sendCommand(cmd) {
      if (!rawState || privacyCurtain) return { ok: false, error: '当前不可操作' };
      const res = applyCommand(rawState, { ...cmd, side: cmd.side || rawState.turn });
      if (res.events && res.events.length > 0) {
        handleEngineEvents(res.events);
      }
      if (res.ok) {
        aiCardsThisStep = 0;
        aiDelay = 0.55;
      }
      pushSnapshot();
      return res;
    },

    // Called every requestAnimationFrame
    tick(dtSec) {
      if (!rawState) return;

      // 1. Fixed 60Hz deterministic physics simulation (pauses cleanly during Hit-Stop Freeze-Frames!)
      if (rawState.phase === 'simulating') {
        if (presentationQueue && presentationQueue.isSimFrozen()) {
          return;
        }
        simAccumulator += Math.min(0.05, dtSec);
        let stepped = false;
        let maxSteps = 4;
        while (simAccumulator >= CONST.FIXED_DT && rawState.phase === 'simulating' && maxSteps-- > 0) {
          simAccumulator -= CONST.FIXED_DT;
          const { settled, events } = stepSimulationTick(rawState);
          stepped = true;
          if (events.length > 0) handleEngineEvents(events);
          // Break out IMMEDIATELY on the exact tick a Secret or Shield triggers Hit-Stop!
          if (presentationQueue && presentationQueue.isSimFrozen()) {
            simAccumulator = 0;
            break;
          }
          if (settled) {
            simAccumulator = 0;
            aiCardsThisStep = 0;
            aiDelay = 0.65;
            break;
          }
        }
        if (stepped) pushSnapshot();
        return;
      }

      // 2. Paced AI turn (strictly waits for PresentationQueue so every card/secret banner is clearly readable!)
      if (mode === 'pve' && rawState.turn === 'p2' && rawState.phase !== 'gameover') {
        if (presentationQueue && presentationQueue.isBusy()) {
          return;
        }

        if (pendingAiShot) {
          aiAimTimer -= dtSec;
          if (aiAimTimer <= 0) {
            const shotCmd = pendingAiShot;
            pendingAiShot = null;
            if (onAiAimPreview) onAiAimPreview(null);
            const res = applyCommand(rawState, shotCmd);
            handleEngineEvents(res.events);
            pushSnapshot();
          }
          return;
        }

        aiDelay -= dtSec;
        if (aiDelay > 0) return;

        const nextCmd = computeNextAiAction(rawState, 'p2', aiCardsThisStep);
        if (!nextCmd) return;

        if (nextCmd.type === 'shoot') {
          pendingAiShot = nextCmd;
          aiAimTimer = 0.62;
          if (onAiAimPreview) {
            onAiAimPreview({
              angle: nextCmd.angle,
              power: nextCmd.power,
              spinX: nextCmd.spinX || 0,
              spinY: nextCmd.spinY || 0,
              elevation: nextCmd.elevation || 0,
            });
          }
          return;
        }

        const res = applyCommand(rawState, nextCmd);
        handleEngineEvents(res.events);
        if (nextCmd.type === 'play_card' && res.ok) {
          aiCardsThisStep++;
          aiDelay = 0.35; // PresentationQueue will add ~0.95s banner hold on top!
        } else if (nextCmd.type === 'place_cue') {
          aiDelay = 0.55;
        } else {
          aiCardsThisStep = 0;
          aiDelay = 0.5;
        }
        pushSnapshot();
      }
    },
  };
}
