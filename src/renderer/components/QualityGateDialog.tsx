import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { Project } from '@shared/types';
import { invoke } from '@/lib/ipc';
import { attempt } from '@/store/dialogs';
import { useSettings } from '@/store/settings';
import { Button, Modal } from './Overlays';
import { inputCls, Toggle } from './ui';
import { splitArgs } from './session/NewSessionDialog';

export function QualityGateDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const [steps, setSteps] = useState<{ name: string; line: string }[]>([]);
  const { settings, update } = useSettings();
  useEffect(() => {
    void invoke('quality:getConfig', { projectId: project.id }).then((s) =>
      setSteps(
        s.map((x) => ({
          name: x.name,
          line: [x.command, ...x.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '),
        })),
      ),
    );
  }, [project.id]);
  return (
    <Modal title={`Quality gate · ${project.name}`} onClose={onClose} width={620}>
      <div className="space-y-3 px-4 py-3">
        <p className="text-[12px] text-muted">
          These commands run in the session&apos;s folder when a session goes idle after changing files, in order,
          stopping at the first failure. A session shows “Ready for review” only when all pass. They run without a
          shell, exactly as written.
        </p>
        {steps.map((s, i) => (
          <div key={i} className="flex gap-2">
            <input
              className={`${inputCls} w-32`}
              value={s.name}
              placeholder="name"
              onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
            />
            <input
              className={`${inputCls} font-mono`}
              value={s.line}
              placeholder="npm test"
              onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, line: e.target.value } : x)))}
            />
            <button
              aria-label="Remove step"
              className="text-faint hover:text-err"
              onClick={() => setSteps(steps.filter((_, j) => j !== i))}
            >
              <X size={14} />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button small onClick={() => setSteps([...steps, { name: '', line: '' }])}>
            <Plus size={12} /> Step
          </Button>
          <Button
            small
            variant="ghost"
            onClick={() =>
              setSteps([
                { name: 'typecheck', line: 'npx tsc --noEmit' },
                { name: 'lint', line: 'npm run lint' },
                { name: 'tests', line: 'npm test' },
              ])
            }
          >
            Use npm example
          </Button>
        </div>
        <Toggle
          checked={settings.qualityGateOnIdle}
          onChange={(v) => void update({ qualityGateOnIdle: v })}
          label="Run automatically when a session goes idle after changes (all projects)"
        />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() =>
              void attempt(async () => {
                const parsed = steps
                  .filter((s) => s.line.trim())
                  .map((s, i) => {
                    const [command, ...args] = splitArgs(s.line);
                    return { name: s.name.trim() || `step ${i + 1}`, command: command!, args };
                  });
                await invoke('quality:setConfig', { projectId: project.id, steps: parsed });
                onClose();
              }, 'Quality gate saved')
            }
          >
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}
