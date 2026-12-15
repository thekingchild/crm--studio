import { Check } from 'lucide-react';
import type { UserAccentKey, WorkspaceAccent } from '@crm-studio/shared';

const swatches = [
  ['indigo', 'Indigo', '#4b5bd6'],
  ['blue', 'Blue', '#2f6cd4'],
  ['violet', 'Violet', '#7348cc'],
  ['teal', 'Teal', '#1a7f7a'],
  ['rose', 'Rose', '#b93d68'],
  ['graphite', 'Graphite', '#34332f'],
] as const;

export function AccentPicker({
  value,
  onSelect,
  onInherit,
  disabled,
}: {
  value: UserAccentKey;
  onSelect: (color: WorkspaceAccent) => void;
  onInherit?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="swatches" role="group" aria-label={onInherit ? 'Personal accent' : 'Workspace accent'} style={{ marginTop: 12, alignItems: 'center' }}>
      {onInherit && (
        <button
          type="button"
          className={'btn btn-sm ' + (value === 'workspace' ? 'btn-primary' : 'btn-secondary')}
          disabled={disabled}
          aria-pressed={value === 'workspace'}
          onClick={onInherit}
        >
          Use workspace color
        </button>
      )}
      {swatches.map(([key, label, color]) => (
        <button
          key={key}
          type="button"
          disabled={disabled}
          className={'sw ' + (value === key ? 'on' : '')}
          style={{ ['--c' as string]: color }}
          aria-label={label}
          title={label}
          aria-pressed={value === key}
          onClick={() => onSelect(key)}
        >
          {value === key && <Check size={12} />}
        </button>
      ))}
    </div>
  );
}
