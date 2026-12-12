/* значки ряда под сообщением: двухтонные, те же, что на сайте (assets/answer-actions.js). Форк, закрепление и правка
   есть только в приложении и нарисованы в той же сетке */
const GLYPHS = {
  copy: (
    <>
      <rect className="tone" x="8.6" y="8.6" width="12" height="12" rx="4" />
      <path d="M5.3 15.2a2.8 2.8 0 0 1-1.9-2.7V7.4a4 4 0 0 1 4-4h5.1a2.8 2.8 0 0 1 2.7 1.9" />
    </>
  ),
  done: <path className="draw" pathLength={1} d="m4.8 12.8 4.7 4.6L19.4 7" />,
  fork: (
    <>
      <circle className="tone" cx="6.9" cy="6" r="2.6" />
      <circle className="tone" cx="17.1" cy="6" r="2.6" />
      <circle className="tone" cx="12" cy="18" r="2.6" />
      <path d="M6.9 8.6v.6a3 3 0 0 0 3 3h4.2a3 3 0 0 0 3-3v-.6M12 12.2v3.2" />
    </>
  ),
  pin: (
    <g transform="rotate(40 12 12)">
      <path className="tone" d="M9.2 3.6h5.600v5.700c0 .9.500 1.700 1.300 2.100l.800.400c.800.400 1.300 1.200 1.300 2.100v.400c0 .600-.500 1.100-1.100 1.100H6.900c-.600 0-1.100-.500-1.100-1.100v-.400c0-.900.500-1.700 1.300-2.100l.800-.400c.800-.400 1.300-1.200 1.300-2.100z" />
      <path d="M12 15.400v5.200M8 3.600h8" />
    </g>
  ),
  edit: (
    <>
      <path className="tone" d="m4.500 19.500.900-4L15.600 5.300a2.200 2.200 0 0 1 3.100 3.100L8.500 18.600z" />
      <path d="m13.700 7.200 3.100 3.100" />
    </>
  ),
};

export type GlyphName = keyof typeof GLYPHS;

export function ActionGlyph({ name }: { name: GlyphName }) {
  return <svg className={`action-glyph is-${name}`} viewBox="0 0 24 24" aria-hidden="true">{GLYPHS[name]}</svg>;
}
