import { Eraser, PenTool, Type } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent } from 'react';

interface SignaturePadProps {
  signatureType: 'drawn' | 'typed';
  signatureData: string;
  onChangeType: (t: 'drawn' | 'typed') => void;
  onChangeData: (data: string) => void;
  allowDrawn?: boolean;
  defaultTypedName?: string;
}

export function SignaturePad({
  signatureType,
  signatureData,
  onChangeType,
  onChangeData,
  allowDrawn = true,
  defaultTypedName = '',
}: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [hasStroke, setHasStroke] = useState(false);

  useEffect(() => {
    if (signatureType === 'drawn' && canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d');
      if (ctx) {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = '#1d1b18';
      }
    }
  }, [signatureType]);

  function getPoint(e: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (!canvasRef.current) return;
    canvasRef.current.setPointerCapture(e.pointerId);
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getPoint(e);
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    drawingRef.current = true;
    setHasStroke(true);
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  }

  function onPointerUp() {
    if (!drawingRef.current || !canvasRef.current) return;
    drawingRef.current = false;
    onChangeData(canvasRef.current.toDataURL('image/png'));
  }

  function clearCanvas() {
    if (!canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    setHasStroke(false);
    onChangeData('');
  }

  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row" style={{ gap: 6 }}>
        {allowDrawn && (
          <button
            type="button"
            className={`btn btn-sm ${signatureType === 'drawn' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => {
              onChangeType('drawn');
              if (!signatureData.startsWith('data:image/')) onChangeData('');
            }}
          >
            <PenTool size={13} /> Draw signature
          </button>
        )}
        <button
          type="button"
          className={`btn btn-sm ${signatureType === 'typed' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => {
            onChangeType('typed');
            if (signatureData.startsWith('data:image/') || !signatureData) {
              onChangeData(defaultTypedName);
            }
          }}
        >
          <Type size={13} /> Type signature
        </button>
        {signatureType === 'drawn' && hasStroke && (
          <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 'auto' }} onClick={clearCanvas}>
            <Eraser size={13} /> Clear
          </button>
        )}
      </div>

      {signatureType === 'drawn' && allowDrawn ? (
        <div
          style={{
            border: '1.5px dashed var(--border-strong)',
            borderRadius: 8,
            background: '#ffffff',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <canvas
            ref={canvasRef}
            width={560}
            height={140}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerUp}
            style={{ width: '100%', height: 140, display: 'block', touchAction: 'none', cursor: 'crosshair' }}
          />
          {!hasStroke && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
                color: '#9c978d',
                fontSize: 13,
              }}
            >
              Draw your signature here
            </div>
          )}
        </div>
      ) : (
        <div className="col" style={{ gap: 8 }}>
          <input
            className="input"
            placeholder="Type your full legal name"
            value={signatureData.startsWith('data:image/') ? '' : signatureData}
            onChange={e => onChangeData(e.target.value)}
          />
          {signatureData && !signatureData.startsWith('data:image/') && (
            <div
              style={{
                padding: '14px 16px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--surface-2)',
                fontFamily: 'Georgia, "Times New Roman", serif',
                fontStyle: 'italic',
                fontSize: 26,
                color: 'var(--text)',
              }}
            >
              {signatureData}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
