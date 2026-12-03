// The Building: a 3D Manhattan office tower for the active project. Each workspace is a floor,
// each agent session has an office, and agents walk to each other when they talk through
// Agent Teams.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Building2, X } from 'lucide-react';
import type { Session, SessionStatus } from '@shared/types';
import { WorkspaceHeader } from '@/components/shell/WorkspaceHeader';
import { invoke, on } from '@/lib/ipc';
import { revealSession } from '@/lib/shortcuts';
import { useData } from '@/store/data';
import { useUi } from '@/store/ui';
import { BuildingScene, type FloorInfo } from './scene';

const SHIRT: Record<string, string> = { opencode: '#f2994a', claude: '#9b7be0', custom: '#6f7f95' };
const DOT: Record<SessionStatus, string> = {
  starting: 'bg-[#9cc8ff]',
  working: 'bg-ok',
  waiting: 'bg-warn',
  idle: 'bg-[#8b93a1]',
  error: 'bg-err',
  exited: 'bg-[#5b616b]',
};

export function BuildingView() {
  const projectId = useUi((s) => s.activeProjectId);
  const activeWs = useUi((s) => s.activeWorkspaceId);
  const projects = useData((s) => s.projects);
  const allWs = useData((s) => s.workspaces);
  const allSessions = useData((s) => s.sessions);
  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  const workspaces = useMemo(
    () => allWs.filter((w) => w.projectId === project?.id).sort((a, b) => a.ordinal - b.ordinal),
    [allWs, project?.id],
  );
  const floors: FloorInfo[] = useMemo(
    () =>
      workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        agents: allSessions
          .filter((s) => s.workspaceId === w.id)
          .sort((a, b) => a.ordinal - b.ordinal)
          .map((s) => ({
            id: s.id,
            name: s.name,
            task: s.taskTitle,
            status: s.status,
            color: SHIRT[s.adapterId] ?? SHIRT.custom!,
            lead: s.isLead,
            paused: s.paused || s.teamPaused,
          })),
      })),
    [workspaces, allSessions],
  );

  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<BuildingScene | null>(null);
  const [floor, setFloor] = useState<number | null>(() => {
    const i = workspaces.findIndex((w) => w.id === activeWs);
    return i >= 0 ? i : workspaces.length ? 0 : null;
  });
  const [picked, setPicked] = useState<string | null>(null);
  // The scene is recreated on a project switch; these refs let the creation effect seed the
  // fresh scene with the data already on screen (the other effects may not run in that commit).
  const latest = useRef({ floors, floor });
  latest.current = { floors, floor };

  // create the scene once per project
  useEffect(() => {
    const el = host.current;
    if (!el || !project) return;
    const scene = new BuildingScene(
      el,
      {
        onPickAgent: (id) => setPicked(id),
        onPickFloor: (k) => setFloor(k),
      },
      project.name,
    );
    sceneRef.current = scene;
    // Seed the fresh scene with the data that is already on screen, so a project switch never
    // shows an empty tower (or the previous project's floor index) for a frame.
    scene.setFloors(latest.current.floors);
    scene.focus(latest.current.floor);
    return () => {
      scene.dispose();
      if (sceneRef.current === scene) sceneRef.current = null;
    };
  }, [project]);

  useEffect(() => sceneRef.current?.setFloors(floors), [floors, project]);
  useEffect(() => sceneRef.current?.focus(floor), [floor, project]);
  // A workspace (floor) can disappear while it is focused (deleted session/workspace, project
  // switch). Keep the selected index inside the new range so the scene and the panel agree.
  useEffect(() => {
    setFloor((k) => {
      if (k === null) return k; // whole building
      if (floors.length === 0) return null;
      return k >= floors.length ? floors.length - 1 : k;
    });
  }, [floors]);
  // Switching project changes what the floor indexes mean: follow the active workspace of the
  // new project instead of keeping an index that pointed into the old project's tower.
  const projectKey = project?.id;
  const shownProject = useRef(projectKey);
  useEffect(() => {
    if (shownProject.current === undefined) shownProject.current = projectKey; // first render
    if (shownProject.current === projectKey) return;
    shownProject.current = projectKey;
    const i = workspaces.findIndex((w) => w.id === activeWs);
    setFloor(i >= 0 ? i : workspaces.length ? 0 : null);
  }, [projectKey, workspaces, activeWs]);
  // The picked agent's session can be closed while its card is open.
  useEffect(() => {
    setPicked((id) => (id && !allSessions.some((s) => s.id === id) ? null : id));
  }, [allSessions]);

  // Agent Teams traffic: animate new messages and tasks (history is not replayed). Message/task
  // ids are passed through so a floor rebuild or a burst of events can never animate the same
  // conversation twice.
  useEffect(() => {
    const seen = new Set<string>();
    const priming = new Map<string, Promise<void>>();
    const prime = async (wsId: string) => {
      const [msgs, tasks] = await Promise.all([
        invoke('team:messages', { workspaceId: wsId }).catch(() => []),
        invoke('team:tasks', { workspaceId: wsId }).catch(() => []),
      ]);
      for (const m of msgs) seen.add(m.id);
      for (const t of tasks) seen.add(t.id);
    };
    for (const w of workspaces) priming.set(w.id, prime(w.id));
    let cancelled = false;
    const off = on('team:event', async ({ workspaceId, kind }) => {
      if (kind !== 'message' && kind !== 'task') return;
      // Wait for this workspace's baseline so a message that arrives while we are still
      // priming is animated once instead of being mistaken for history.
      const baseline = priming.get(workspaceId);
      if (!baseline) return;
      await baseline;
      // The view re-subscribed while this handler was waiting: let the fresh handler own it.
      if (cancelled) return;
      const scene = sceneRef.current;
      if (!scene) return;
      if (kind === 'message') {
        const msgs = await invoke('team:messages', { workspaceId }).catch(() => []);
        if (cancelled) return;
        // Only this workspace's own notes: `workspaceId` is the scope, and the scene dedupes by
        // message id as a second line of defence.
        for (const m of msgs) {
          if (seen.has(m.id) || m.workspaceId !== workspaceId) continue;
          seen.add(m.id);
          if (m.from) scene.walk(m.from, m.to, m.body, `msg:${m.id}`);
          else scene.notify(m.to, m.body, 'You', `msg:${m.id}`);
        }
      } else {
        const tasks = await invoke('team:tasks', { workspaceId }).catch(() => []);
        if (cancelled) return;
        for (const t of tasks) {
          if (seen.has(t.id) || t.workspaceId !== workspaceId) continue;
          seen.add(t.id);
          if (!t.assignee) continue;
          if (t.creator) scene.walk(t.creator, t.assignee, `New task: ${t.title}`, `task:${t.id}`);
          else scene.notify(t.assignee, t.title, 'New task', `task:${t.id}`);
        }
      }
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [workspaces]);

  const pickedSession: Session | undefined = allSessions.find((s) => s.id === picked);
  const counts = (agents: FloorInfo['agents']) => ({
    working: agents.filter((a) => a.status === 'working').length,
    waiting: agents.filter((a) => a.status === 'waiting').length,
  });

  if (!project) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <WorkspaceHeader />
        <div className="flex flex-1 items-center justify-center text-[13px] text-muted">
          Add a project to open its building.
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceHeader />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={host} className="absolute inset-0" aria-label={`${project.name} building, 3D view`} />

        {/* elevator panel */}
        <nav
          className="absolute top-4 right-4 flex w-[230px] flex-col overflow-hidden rounded-2xl bg-[#121418]/85 text-[12.5px] shadow-[0_20px_60px_rgba(0,0,0,0.45)] ring-1 ring-white/[0.08] backdrop-blur-xl"
          aria-label="Floors"
        >
          <div className="flex items-center gap-2 border-b border-white/[0.06] px-3.5 py-2.5">
            <Building2 size={14} className="text-white/60" />
            <span className="flex-1 truncate font-medium text-white">{project.name}</span>
          </div>
          <div className="max-h-[50vh] overflow-y-auto p-1.5">
            {[...floors.keys()].reverse().map((k) => {
              const f = floors[k]!;
              const c = counts(f.agents);
              const active = floor === k;
              return (
                <button
                  key={f.id}
                  onClick={() => setFloor(k)}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${active ? 'bg-white/[0.1] text-white' : 'text-white/70 hover:bg-white/[0.05]'}`}
                >
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${active ? 'bg-white text-black' : 'bg-white/[0.08]'}`}
                  >
                    {k + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{f.name}</span>
                    <span className="block text-[11px] text-white/40">
                      {f.agents.length} agent{f.agents.length === 1 ? '' : 's'}
                      {c.working ? ` · ${c.working} working` : ''}
                      {c.waiting ? ` · ${c.waiting} need you` : ''}
                    </span>
                  </span>
                  {c.waiting > 0 && <span className="h-2 w-2 rounded-full bg-warn" />}
                </button>
              );
            })}
          </div>
          <button
            onClick={() => setFloor(null)}
            className={`border-t border-white/[0.06] px-3.5 py-2.5 text-left transition-colors ${floor === null ? 'text-white' : 'text-white/60 hover:text-white'}`}
          >
            Whole building
          </button>
        </nav>

        {/* legend */}
        <div className="pointer-events-none absolute bottom-4 left-4 flex gap-3 rounded-full bg-[#121418]/80 px-3.5 py-1.5 text-[11.5px] text-white/70 ring-1 ring-white/[0.08] backdrop-blur-xl">
          {(['working', 'waiting', 'idle', 'exited'] as const).map((s) => (
            <span key={s} className="flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${DOT[s]}`} />
              {s === 'waiting' ? 'needs you' : s === 'exited' ? 'away' : s}
            </span>
          ))}
          <span className="text-white/40">· drag to rotate · scroll to zoom</span>
        </div>

        {/* picked agent */}
        {pickedSession && (
          <div className="chat-pop absolute bottom-4 right-4 w-[300px] rounded-2xl bg-[#121418]/90 p-4 text-[12.5px] shadow-[0_20px_60px_rgba(0,0,0,0.45)] ring-1 ring-white/[0.08] backdrop-blur-xl">
            <div className="flex items-start gap-2">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[pickedSession.status]}`} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-medium text-white">{pickedSession.name}</div>
                <div className="text-white/50">{pickedSession.taskTitle || 'No task title'}</div>
              </div>
              <button className="text-white/40 hover:text-white" onClick={() => setPicked(null)} aria-label="Close">
                <X size={14} />
              </button>
            </div>
            <button
              onClick={() => revealSession(pickedSession.id)}
              className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-full bg-white py-1.5 text-[12.5px] font-medium text-black hover:bg-white/90"
            >
              Open session <ArrowUpRight size={13} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
