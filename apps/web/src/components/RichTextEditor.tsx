import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Heading2, Heading3, Italic, List, ListOrdered, Quote, Redo2, Undo2 } from 'lucide-react';
import { useEffect } from 'react';
import { MERGE_FIELD_DEFINITIONS } from '@crm-studio/shared';

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
  showMergeFields?: boolean;
  tokens?: readonly string[];
  mergeCategories?: Array<'Customer' | 'Workspace' | 'Document' | 'Contract'>;
}

export function RichTextEditor({ value, onChange, minHeight = 160, showMergeFields = true, tokens, mergeCategories }: RichTextEditorProps) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: value || '<p></p>',
    immediatelyRender: false,
    onUpdate: ({ editor: ed }) => {
      onChange(ed.getHTML());
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (value !== editor.getHTML()) {
      editor.commands.setContent(value || '<p></p>', { emitUpdate: false });
    }
  }, [value, editor]);

  const fields = tokens
    ? tokens.map(label => ({ label, token: '{{' + label + '}}' }))
    : mergeCategories
      ? MERGE_FIELD_DEFINITIONS.filter(f => mergeCategories.includes(f.category))
      : MERGE_FIELD_DEFINITIONS;

  if (!editor) {
    return <textarea className="input" style={{ minHeight, width: '100%', fontFamily: 'inherit' }} value={value} onChange={e => onChange(e.target.value)} />;
  }

  return (
    <div
      style={{
        border: '1px solid var(--border)',
        borderRadius: 8,
        background: 'var(--surface)',
        overflow: 'hidden',
      }}
    >
      <div
        className="row"
        style={{
          padding: '6px 8px',
          gap: 4,
          flexWrap: 'wrap',
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface-2)',
        }}
      >
        <button
          type="button"
          className={`ibtn ibtn-xs ${editor.isActive('bold') ? 'on' : ''}`}
          title="Bold"
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={13} />
        </button>
        <button
          type="button"
          className={`ibtn ibtn-xs ${editor.isActive('italic') ? 'on' : ''}`}
          title="Italic"
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={13} />
        </button>
        <button
          type="button"
          className={`ibtn ibtn-xs ${editor.isActive('heading', { level: 2 }) ? 'on' : ''}`}
          title="Heading 2"
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 size={13} />
        </button>
        <button
          type="button"
          className={`ibtn ibtn-xs ${editor.isActive('heading', { level: 3 }) ? 'on' : ''}`}
          title="Heading 3"
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          <Heading3 size={13} />
        </button>
        <button
          type="button"
          className={`ibtn ibtn-xs ${editor.isActive('bulletList') ? 'on' : ''}`}
          title="Bullet List"
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List size={13} />
        </button>
        <button
          type="button"
          className={`ibtn ibtn-xs ${editor.isActive('orderedList') ? 'on' : ''}`}
          title="Numbered List"
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered size={13} />
        </button>
        <button
          type="button"
          className={`ibtn ibtn-xs ${editor.isActive('blockquote') ? 'on' : ''}`}
          title="Quote"
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <Quote size={13} />
        </button>
        <span style={{ width: 1, height: 16, background: 'var(--border)', margin: '0 4px' }} />
        <button type="button" className="ibtn ibtn-xs" title="Undo" onClick={() => editor.chain().focus().undo().run()}>
          <Undo2 size={13} />
        </button>
        <button type="button" className="ibtn ibtn-xs" title="Redo" onClick={() => editor.chain().focus().redo().run()}>
          <Redo2 size={13} />
        </button>

        {showMergeFields && (
          <select
            className="input"
            aria-label="Insert placeholder"
            style={{ marginLeft: 'auto', height: 26, fontSize: 11.5, padding: '0 8px', width: 185 }}
            value=""
            onChange={e => {
              if (!e.target.value) return;
              editor.chain().focus().insertContent(e.target.value).run();
            }}
          >
            <option value="">+ Insert merge field…</option>
            {fields.map(f => (
              <option key={f.token} value={f.token}>
                {f.label} ({f.token})
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="tiptap-wrap" style={{ padding: '10px 12px', minHeight, cursor: 'text' }} onClick={() => editor.chain().focus().run()}>
        <EditorContent editor={editor} />
      </div>
      <style>{`
        .tiptap-wrap .ProseMirror { outline: none; min-height: ${Math.max(80, minHeight - 20)}px; font-size: 13.5px; line-height: 1.6; }
        .tiptap-wrap .ProseMirror p { margin: 0 0 8px; }
        .tiptap-wrap .ProseMirror h2 { font-size: 16px; margin: 12px 0 6px; font-weight: 600; }
        .tiptap-wrap .ProseMirror h3 { font-size: 14px; margin: 10px 0 4px; font-weight: 600; }
        .tiptap-wrap .ProseMirror ul, .tiptap-wrap .ProseMirror ol { padding-left: 20px; margin: 0 0 8px; }
        .tiptap-wrap .ProseMirror blockquote { border-left: 3px solid var(--border-strong); padding-left: 10px; color: var(--text-2); margin: 8px 0; }
      `}</style>
    </div>
  );
}
