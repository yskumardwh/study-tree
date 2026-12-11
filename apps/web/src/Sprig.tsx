/**
 * A chat's shape at a glance (UI pass 2, 8c): one dot per question on a stem (at most 6; a longer chat is squeezed
 * onto 6), a yellow leaf for each branch on the question it hangs from.
 */
export function Sprig(props: { questions: number; branchAt: number[] }) {
  const W = 44;
  const Y = 13;
  const dots = Math.min(Math.max(props.questions, 1), 6);
  const xOf = (i: number) => (dots === 1 ? 8 : 6 + (i * (W - 12)) / (dots - 1));
  const dotOf = (q: number) =>
    props.questions <= 6 ? q - 1 : Math.round(((q - 1) * (dots - 1)) / Math.max(props.questions - 1, 1));
  const seen = new Map<number, number>();
  return (
    <svg className="sprig" width={W} height={18} viewBox={`0 0 ${W} 18`} aria-hidden="true">
      <path d={`M2 ${Y} H${W - 2}`} className="sprig-stem" />
      {props.branchAt.map((q, n) => {
        const i = Math.max(0, Math.min(dots - 1, dotOf(q)));
        const k = seen.get(i) ?? 0;
        seen.set(i, k + 1);
        const x = xOf(i);
        const dir = k % 2 === 0 ? 1 : -1; // alternate right / left
        const tipX = x + dir * (5 + 2 * Math.floor(k / 2));
        const tipY = 4 - Math.floor(k / 2);
        return (
          <g key={n}>
            <path d={`M${x} ${Y} L${tipX} ${tipY + 2}`} className="sprig-twig" />
            <ellipse cx={tipX + dir * 1.5} cy={tipY + 1} rx={3.6} ry={2.4} className="sprig-leaf" />
          </g>
        );
      })}
      {props.questions > 0 &&
        Array.from({ length: dots }, (_, i) => <circle key={i} cx={xOf(i)} cy={Y} r={2.3} className="sprig-dot" />)}
    </svg>
  );
}
