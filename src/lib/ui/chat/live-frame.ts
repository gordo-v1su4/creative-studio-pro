import { GEMINI_FRAME_WIDTH } from '$lib/domain/gemini-live';
import type { MarkPoint } from './live-marks.svelte';

/**
 * One frame for Gemini Live (R&D): the picture on screen, scaled to at most 768 px wide, with the operator's marks
 * drawn on it in red and a small label (shot code, frame) in the corner, as base64 JPEG. Null when the picture can't
 * be read (nothing loaded yet, or a source the browser won't let us read).
 */
export function grabFrame(source: CanvasImageSource, label: string, strokes: MarkPoint[][]): string | null {
	const element = source as HTMLVideoElement | HTMLCanvasElement;
	const width = 'videoWidth' in element ? element.videoWidth : (element as HTMLCanvasElement).width;
	const height = 'videoHeight' in element ? element.videoHeight : (element as HTMLCanvasElement).height;
	if (!width || !height) return null;
	const scale = Math.min(1, GEMINI_FRAME_WIDTH / width);
	const canvas = document.createElement('canvas');
	canvas.width = Math.round(width * scale);
	canvas.height = Math.round(height * scale);
	const context = canvas.getContext('2d');
	if (!context) return null;
	try {
		context.drawImage(source, 0, 0, canvas.width, canvas.height);
		if (strokes.length && 'getBoundingClientRect' in element) {
			const rect = element.getBoundingClientRect();
			// Where the picture sits in its element (object-fit: contain), so a mark lands where it was drawn.
			const fit = Math.min(rect.width / width, rect.height / height);
			const shownW = width * fit, shownH = height * fit;
			const left = rect.left + (rect.width - shownW) / 2, top = rect.top + (rect.height - shownH) / 2;
			context.strokeStyle = '#ff2d2d';
			context.lineWidth = Math.max(3, canvas.width / 200);
			context.lineCap = 'round';
			context.lineJoin = 'round';
			for (const stroke of strokes) {
				context.beginPath();
				stroke.forEach((point, i) => {
					const x = ((point.x - left) / shownW) * canvas.width, y = ((point.y - top) / shownH) * canvas.height;
					if (i) context.lineTo(x, y); else context.moveTo(x, y);
				});
				context.stroke();
			}
		}
		if (label) {
			context.font = `${Math.max(12, Math.round(canvas.width / 48))}px monospace`;
			const pad = 6, w = context.measureText(label).width;
			context.fillStyle = 'rgba(0,0,0,0.6)';
			context.fillRect(0, 0, w + pad * 2, Math.round(canvas.width / 48) + pad * 2);
			context.fillStyle = '#fff';
			context.textBaseline = 'top';
			context.fillText(label, pad, pad);
		}
		return canvas.toDataURL('image/jpeg', 0.75).split(',')[1] ?? null;
	} catch {
		return null;
	}
}
