import { useLayoutEffect, useRef, useState } from 'react';
import { type LabelProps, Sankey, type SankeyLinkProps, type SankeyNodeProps, useChartWidth } from 'recharts';
import { FullText } from '@/components/FullText';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { useShownAmount } from '@/lib/shown-amount';
import type { Flow, FlowNode } from '@/lib/spending-flow';
import { cn } from '@/lib/utils';
import { outlineFits, seriesKey, slicePaint, tintOpacity } from './slice-style';

// Flow: the period as a Sankey. Income, transfers and money from the balance run
// from the left into one Total and out to the spending slices, transfers and what
// was left over on the right. Nodes keep the flow's order (`sort={false}`). A node
// takes the colour its slice has in every chart (a category's own with its outline,
// Uncategorized and Other muted); Total and the transfers are muted, what was left over is
// `--positive`, money from the balance `--negative`. Widths are whole minor units; amounts shown are formatted from
// the minor units, or masked. A narrow card names the nodes without amounts.

interface CategoryFlowChartProps {
  readonly flow: Flow;
  readonly currency: string;
  /** The card's size step: the chart's height, as Map's, unless the card has a set height. */
  readonly step: number;
}

/** The pixels of the chart's height class per step (`h-40`, `h-80`, `h-96`) at the default root size, until the chart is measured. */
function heightOf(step: number): number {
  return step <= 0 ? 160 : step === 1 ? 320 : 384;
}

/** The chart's own height, which the node padding needs before the chart draws. */
function useChartBoxHeight(step: number) {
  const box = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(() => heightOf(step));
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const measure = () => setHeight(element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { box, height };
}

const nodeWidth = 8;
/** Room above the chart for the Total label. */
const top = 28;
const bottom = 8;
/** A label's line height; a node whose slot is lower draws no label. */
const lineHeight = 16;
/** Between a node and its label. */
const gap = 6;

interface Tip {
  readonly label: string;
  readonly minor: string;
}

interface NodeDatum {
  readonly name: string;
  readonly tip: Tip;
}

interface LinkDatum {
  readonly source: number;
  readonly target: number;
  readonly value: number;
  readonly tip: Tip;
}

function colourOf({ kind, colour }: FlowNode): string {
  if (kind === 'leftOver') return 'var(--positive)';
  if (kind === 'balance') return 'var(--negative)';
  return colour ?? 'var(--muted-foreground)';
}

/** The `--color-s<index>` of each node, in drawing order, for `ChartContainer`'s `style`. */
function flowConfig(nodes: readonly FlowNode[]): ChartConfig {
  return Object.fromEntries(nodes.map((node, index) => [seriesKey(index), { label: node.label, color: colourOf(node) }]));
}

/** SVG paint of a node: a slice's as Share draws it; the others solid, Total lighter. */
function nodePaint(node: FlowNode, index: number) {
  switch (node.kind) {
    case 'category':
    case 'uncategorized':
    case 'other':
      return slicePaint({ kind: node.kind, colour: node.colour }, index);
    case 'total':
      return { fill: `var(--color-${seriesKey(index)})`, fillOpacity: 0.6 };
    case 'transfer':
    case 'leftOver':
    case 'balance':
      return { fill: `var(--color-${seriesKey(index)})`, fillOpacity: 1 };
  }
}

/** Whether `node` is money that is neither income nor spending: a transfer, or what changed on the counted accounts. */
function isMovement({ kind }: FlowNode): boolean {
  return kind === 'transfer' || kind === 'leftOver' || kind === 'balance';
}

/** The text alternative: “Income €3,124.99, spending €1,866.05, from Rainy day €200.00, left on Girokonto €1,458.94”. */
function flowLabel(flow: Flow, shown: (minor: string) => string): string {
  const movements = [...flow.left, ...flow.right]
    .filter(isMovement)
    .map(({ label, minor }) => `${label.charAt(0).toLowerCase()}${label.slice(1)} ${shown(minor.toString())}`);
  return [`Income ${shown(flow.incomeMinor.toString())}`, `spending ${shown(flow.spendingMinor.toString())}`, ...movements].join(', ');
}

export function CategoryFlowChart({ flow, currency, step }: CategoryFlowChartProps) {
  const shown = useShownAmount();
  const { box, height } = useChartBoxHeight(step);
  const nodes = [...flow.left, flow.middle, ...flow.right];
  const middle = flow.left.length;
  // Room between the nodes for one label line, shrunk so the tallest column keeps at least half the height.
  const tallest = Math.max(flow.left.length, flow.right.length, 1);
  const nodePadding = tallest <= 1 ? lineHeight : Math.min(18, Math.floor((height - top - bottom) / 2 / (tallest - 1)));
  const data: { nodes: NodeDatum[]; links: LinkDatum[] } = {
    nodes: nodes.map((node) => ({ name: node.label, tip: { label: node.label, minor: node.minor.toString() } })),
    links: [
      ...flow.left.map((node, index) => ({
        source: index,
        target: middle,
        value: Number(node.minor),
        tip: { label: isMovement(node) ? node.label : `${node.label} to ${flow.middle.label}`, minor: node.minor.toString() },
      })),
      ...flow.right.map((node, index) => ({
        source: middle,
        target: middle + 1 + index,
        value: Number(node.minor),
        tip: { label: isMovement(node) ? node.label : `${flow.middle.label} to ${node.label}`, minor: node.minor.toString() },
      })),
    ],
  };
  const amount = (minor: bigint | string) => shown(minor.toString(), currency);

  return (
    <div
      ref={box}
      role="img"
      aria-label={flowLabel(flow, (minor) => shown(minor, currency))}
      className="set-height:flex set-height:grow set-height:flex-col"
    >
      <ChartContainer
        fill
        config={flowConfig(nodes)}
        aria-hidden="true"
        className={cn('aspect-auto w-full set-height:min-h-40', step <= 0 ? 'h-40' : step === 1 ? 'h-80' : 'h-96')}
      >
        <Sankey
          data={data}
          sort={false}
          verticalAlign="top"
          nodeWidth={nodeWidth}
          nodePadding={nodePadding}
          margin={{ top, right: 0, bottom, left: 0 }}
          accessibilityLayer={false}
          node={(props: SankeyNodeProps) => {
            const node = nodes[props.index];
            return node === undefined ? null : <FlowNodeShape {...props} node={node} />;
          }}
          // Beside the nodes, not in them: the chart counts all that a node holds as the node, and shows its tooltip there.
          label={<FlowNodeLabel nodes={nodes} nodePadding={nodePadding} amount={amount} />}
          link={(props: SankeyLinkProps) => {
            const outer = props.index < middle ? props.index : middle + 1 + (props.index - middle);
            return <FlowLinkShape {...props} colour={`var(--color-${seriesKey(outer)})`} />;
          }}
        >
          <ChartTooltip
            isAnimationActive={false}
            content={({ active, payload }) => {
              // Sankey's tooltip entry wraps the hovered node or link datum in its own `payload`.
              const tip = (payload?.[0]?.payload as { readonly payload?: { readonly tip?: Tip } } | undefined)?.payload?.tip;
              if (!active || tip === undefined) return null;
              return (
                <div className="grid min-w-32 gap-1 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
                  <p className="font-medium">{tip.label}</p>
                  <p className="font-medium text-foreground tabular-nums">{amount(tip.minor)}</p>
                </div>
              );
            }}
          />
        </Sankey>
      </ChartContainer>
    </div>
  );
}

interface FlowNodeShapeProps extends SankeyNodeProps {
  readonly node: FlowNode;
}

/** A node's bar. */
function FlowNodeShape({ x, y, width, height, index, node }: FlowNodeShapeProps) {
  const paint = nodePaint(node, index);
  const outlined = node.kind === 'category' && outlineFits(height);
  // The outline stays inside the node, because the chart's edge would cut off half of it.
  const inset = outlined ? 0.5 : 0;
  return (
    <g data-flow-node={node.side} data-label={node.label}>
      <rect
        x={x + inset}
        y={y + inset}
        width={width - 2 * inset}
        height={Math.max(height, 2) - 2 * inset}
        rx={2}
        {...paint}
        {...(node.kind === 'category' && !outlined ? { stroke: 'none' } : {})}
      />
    </g>
  );
}

/** `viewBox` is the node's bar and `index` its place among `nodes`; the chart adds both. */
interface FlowNodeLabelProps extends Pick<LabelProps, 'viewBox' | 'index'> {
  readonly nodes: readonly FlowNode[];
  readonly nodePadding: number;
  /** An amount as shown: formatted, or masked. */
  readonly amount: (minor: bigint) => string;
}

/** A node's label beside its bar, towards the middle; Total's sits above it. A node whose slot is too low has none. */
function FlowNodeLabel({ viewBox, index, nodes, nodePadding, amount }: FlowNodeLabelProps) {
  const chartWidth = useChartWidth() ?? 0;
  const node = index === undefined ? undefined : nodes[index];
  if (node === undefined || viewBox === undefined || !('height' in viewBox)) return null;
  const { x, y, width, height } = viewBox;
  if (node.side !== 'middle' && height + nodePadding < lineHeight) return null;
  const label = (
    <>
      {/* Takes the pointer, unlike the rest of the label, so a cut-off name can show its tooltip. */}
      <FullText className="pointer-events-auto font-medium">{node.label}</FullText>
      <span className="shrink-0 text-muted-foreground tabular-nums @max-2xl/card:hidden">{amount(node.minor)}</span>
    </>
  );
  const sideWidth = Math.max(0, (chartWidth - nodeWidth) / 2 - nodeWidth - 2 * gap);
  return (
    <g data-flow-label={node.side} data-label={node.label}>
      {node.side === 'middle' ? (
        <foreignObject
          x={Math.max(0, x + width / 2 - 96)}
          y={y - top}
          width={Math.min(192, chartWidth)}
          height={lineHeight + 4}
          className="pointer-events-none"
        >
          <div className="flex justify-center gap-1.5 text-xs leading-4 text-foreground">{label}</div>
        </foreignObject>
      ) : (
        <foreignObject
          x={node.side === 'left' ? x + width + gap : x - gap - sideWidth}
          y={y + height / 2 - lineHeight / 2}
          width={sideWidth}
          height={lineHeight}
          className="pointer-events-none"
        >
          <div className={cn('flex gap-1.5 text-xs leading-4 text-foreground', node.side === 'right' && 'justify-end')}>{label}</div>
        </foreignObject>
      )}
    </g>
  );
}

interface FlowLinkShapeProps extends SankeyLinkProps {
  readonly colour: string;
}

/**
 * A link as a band in the colour of its outer node, so faint that a label's muted amount over it keeps 4.5:1
 * (contrast.spec.ts), with no hover raise: the tooltip names a hovered link.
 */
function FlowLinkShape({ sourceX, sourceY, sourceControlX, targetX, targetY, targetControlX, linkWidth, colour }: FlowLinkShapeProps) {
  return (
    <path
      d={`M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`}
      fill="none"
      stroke={colour}
      strokeWidth={Math.max(linkWidth, 1)}
      strokeOpacity={tintOpacity}
    />
  );
}
