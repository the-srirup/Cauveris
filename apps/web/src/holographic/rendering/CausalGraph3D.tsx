/**
 * 3D Causal Graph Rendering Component (React Three Fiber)
 * Forensic topology view with root-cause beacons, upstream/downstream blast-radius rings,
 * ambiguity blind-spot halos, directional edge arrows, and latency tags.
 */

import React, { useRef, useState, useMemo, useCallback, useEffect, useLayoutEffect } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { CausalNode, CausalLink } from "../types";
import { getNodeColor, getLinkColor } from "../utils/colorPalettes";

const EMISSIVE_SELECTED = new THREE.Color("#38bdf8");
const EMISSIVE_ROOT = new THREE.Color("#ef4444");
const EMISSIVE_UPSTREAM = new THREE.Color("#f59e0b");
const EMISSIVE_DOWNSTREAM = new THREE.Color("#fb7185");
const EMISSIVE_NONE = new THREE.Color(0x000000);
const UP_VECTOR = new THREE.Vector3(0, 1, 0);

type NodeForensicRole = "selected" | "root" | "path" | "upstream" | "downstream" | "normal";
type EdgeForensicRole = "path" | "upstream" | "downstream" | "normal";

interface NodeLabelSpriteProps {
  text: string;
  healthPct: number;
  role: NodeForensicRole;
  isHovered: boolean;
  yOffset: number;
}

const NodeLabelSprite = React.memo(function NodeLabelSprite({
  text,
  healthPct,
  role,
  isHovered,
  yOffset,
}: NodeLabelSpriteProps) {
  const texture = useMemo(() => {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = 420;
    canvas.height = 76;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.clearRect(0, 0, 420, 76);

    const x = 8,
      y = 8,
      w = 404,
      h = 60,
      r = 12;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);

    const isHighlighted = role !== "normal";
    ctx.fillStyle =
      role === "selected"
        ? "rgba(12, 24, 38, 0.96)"
        : role === "root"
          ? "rgba(45, 10, 14, 0.94)"
          : isHovered || isHighlighted
            ? "rgba(15, 23, 42, 0.92)"
            : "rgba(2, 6, 23, 0.78)";
    ctx.fill();

    ctx.lineWidth = role === "selected" || role === "root" ? 3 : 2;
    ctx.strokeStyle =
      role === "selected"
        ? "#38bdf8"
        : role === "root"
          ? "#ef4444"
          : role === "path"
            ? "#f97316"
            : role === "upstream"
              ? "#f59e0b"
              : role === "downstream"
                ? "#fb7185"
                : isHovered
                  ? "#64748b"
                  : "rgba(51, 65, 85, 0.5)";
    ctx.stroke();

    ctx.font = role === "selected" || role === "root" ? "bold 22px monospace" : "20px monospace";
    ctx.fillStyle =
      role === "selected"
        ? "#38bdf8"
        : role === "root"
          ? "#fca5a5"
          : isHovered
            ? "#f1f5f9"
            : "#cbd5e1";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    let display = text;
    if (display.length > 19) {
      display = display.slice(0, 17) + "…";
    }
    ctx.fillText(display, 24, 38);

    // Health badge on right side of label
    ctx.textAlign = "right";
    ctx.font = "bold 20px monospace";
    ctx.fillStyle =
      healthPct < 40 ? "#f87171" : healthPct < 75 ? "#fbbf24" : "#34d399";
    ctx.fillText(`${healthPct}%`, 396, 38);

    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }, [text, healthPct, role, isHovered]);

  useEffect(() => {
    return () => {
      texture?.dispose();
    };
  }, [texture]);

  if (!texture) return null;

  const scaleX = role === "selected" || role === "root" ? 24 : 20;
  const scaleY = role === "selected" || role === "root" ? 4.4 : 3.6;

  return (
    <sprite position={[0, yOffset, 0]} scale={[scaleX, scaleY, 1]}>
      <spriteMaterial map={texture} transparent depthTest={false} depthWrite={false} />
    </sprite>
  );
});

interface EdgeLatencySpriteProps {
  latencyMs: number;
  position: [number, number, number];
  accentColor: string;
}

const EdgeLatencySprite = React.memo(function EdgeLatencySprite({
  latencyMs,
  position,
  accentColor,
}: EdgeLatencySpriteProps) {
  const texture = useMemo(() => {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 48;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.clearRect(0, 0, 160, 48);
    ctx.beginPath();
    ctx.roundRect(6, 6, 148, 36, 8);
    ctx.fillStyle = "rgba(9, 13, 22, 0.9)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = accentColor;
    ctx.stroke();

    ctx.font = "bold 20px monospace";
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${latencyMs.toFixed(1)}ms`, 80, 24);

    const tex = new THREE.CanvasTexture(canvas);
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }, [latencyMs, accentColor]);

  useEffect(() => {
    return () => {
      texture?.dispose();
    };
  }, [texture]);

  if (!texture) return null;

  return (
    <sprite position={position} scale={[11, 3.3, 1]}>
      <spriteMaterial map={texture} transparent depthTest={false} depthWrite={false} />
    </sprite>
  );
});

interface NodeMeshProps {
  node: CausalNode;
  isSelected: boolean;
  isHovered: boolean;
  role: NodeForensicRole;
  isRootSuspect: boolean;
  hasAnomaly: boolean;
  hasAmbiguity: boolean;
  dimmed: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}

const NodeMesh = React.memo(function NodeMesh({
  node,
  isSelected,
  isHovered,
  role,
  isRootSuspect,
  hasAnomaly,
  hasAmbiguity,
  dimmed,
  onSelect,
  onHover,
}: NodeMeshProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const beaconRef = useRef<THREE.Mesh>(null);
  const color = useMemo(() => getNodeColor(node.type, node.health), [node.type, node.health]);
  const hoverEmissive = useMemo(() => new THREE.Color(color).multiplyScalar(0.45), [color]);

  const visualStateRef = useRef({ isSelected, isHovered, isRootSuspect });
  visualStateRef.current = { isSelected, isHovered, isRootSuspect };

  useFrame((state) => {
    if (meshRef.current) {
      meshRef.current.rotation.y = state.clock.elapsedTime * 0.25;
      const { isSelected: sel, isHovered: hov, isRootSuspect: root } = visualStateRef.current;
      if (sel || hov || root) {
        const pulse = 1.0 + (sel ? 0.14 : 0.09) * Math.sin(state.clock.elapsedTime * 4);
        meshRef.current.scale.setScalar(pulse);
      } else {
        meshRef.current.scale.setScalar(1.0);
      }
    }
    if (beaconRef.current) {
      beaconRef.current.rotation.z = state.clock.elapsedTime * 0.9;
    }
  });

  const radius = Math.max(5, Math.min(22, node.radius || 10));
  const healthPct = Math.round(Math.max(0, Math.min(1, node.health)) * 100);

  const emissive = isSelected
    ? EMISSIVE_SELECTED
    : isRootSuspect
      ? EMISSIVE_ROOT
      : role === "upstream"
        ? EMISSIVE_UPSTREAM
        : role === "downstream"
          ? EMISSIVE_DOWNSTREAM
          : isHovered
            ? hoverEmissive
            : EMISSIVE_NONE;

  return (
    <group position={[node.position.x, node.position.y, node.position.z]}>
      <mesh
        ref={meshRef}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(node.id);
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          onHover(node.id);
        }}
        onPointerOut={() => onHover(null)}
      >
        <sphereGeometry args={[radius, 24, 24]} />
        <meshStandardMaterial
          color={color}
          emissive={emissive}
          emissiveIntensity={isSelected ? 0.6 : isRootSuspect ? 0.45 : role !== "normal" ? 0.3 : 0.15}
          roughness={0.32}
          metalness={0.18}
          transparent={dimmed}
          opacity={dimmed ? 0.32 : 1.0}
        />
      </mesh>

      {/* Outer selection ring */}
      {isSelected && (
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <ringGeometry args={[radius * 1.32, radius * 1.54, 32]} />
          <meshBasicMaterial color="#38bdf8" side={THREE.DoubleSide} transparent opacity={0.9} />
        </mesh>
      )}

      {/* #1 Root cause suspect beacon ring */}
      {isRootSuspect && (
        <mesh ref={beaconRef} rotation={[Math.PI / 2, 0, 0]}>
          <ringGeometry args={[radius * 1.62, radius * 1.88, 6]} />
          <meshBasicMaterial color="#ef4444" side={THREE.DoubleSide} transparent opacity={0.85} />
        </mesh>
      )}

      {/* Upstream contributor / downstream blast-radius ring */}
      {!isSelected && (role === "upstream" || role === "downstream" || role === "path") && (
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <ringGeometry args={[radius * 1.25, radius * 1.44, 32]} />
          <meshBasicMaterial
            color={role === "upstream" ? "#f59e0b" : role === "path" ? "#f97316" : "#fb7185"}
            side={THREE.DoubleSide}
            transparent
            opacity={0.85}
          />
        </mesh>
      )}

      {/* Anomaly pulse halo */}
      {hasAnomaly && !isRootSuspect && (
        <mesh rotation={[0, Math.PI / 4, 0]}>
          <ringGeometry args={[radius * 1.18, radius * 1.28, 24]} />
          <meshBasicMaterial color="#f59e0b" side={THREE.DoubleSide} transparent opacity={0.7} />
        </mesh>
      )}

      {/* Unobserved blind-spot wireframe sphere for ambiguity regions */}
      {hasAmbiguity && (
        <mesh>
          <sphereGeometry args={[radius * 1.42, 12, 12]} />
          <meshBasicMaterial color="#a855f7" wireframe transparent opacity={0.42} />
        </mesh>
      )}

      {/* Node label with live health % */}
      <NodeLabelSprite
        text={node.label || node.name || node.id}
        healthPct={healthPct}
        role={role}
        isHovered={isHovered}
        yOffset={radius + 7}
      />
    </group>
  );
});

interface LinkLineProps {
  link: CausalLink;
  nodesMap: Map<string, CausalNode>;
  edgeRole: EdgeForensicRole;
  dimmed: boolean;
  showLatency: boolean;
}

const LinkLine = React.memo(function LinkLine({
  link,
  nodesMap,
  edgeRole,
  dimmed,
  showLatency,
}: LinkLineProps) {
  const srcId = typeof link.source === "object" ? (link.source as any).id : link.source;
  const tgtId = typeof link.target === "object" ? (link.target as any).id : link.target;
  const src = nodesMap.get(srcId);
  const tgt = nodesMap.get(tgtId);

  const edgeColor = useMemo(() => {
    if (edgeRole === "path") return "#f97316";
    if (edgeRole === "upstream") return "#f59e0b";
    if (edgeRole === "downstream") return "#fb7185";
    return getLinkColor(link.strength, link.type);
  }, [edgeRole, link.strength, link.type]);

  const lineObj = useMemo(() => {
    if (!src || !tgt) return null;

    const start = new THREE.Vector3(src.position.x, src.position.y, src.position.z);
    const end = new THREE.Vector3(tgt.position.x, tgt.position.y, tgt.position.z);

    const geom = new THREE.BufferGeometry().setFromPoints([start, end]);
    const baseOpacity =
      edgeRole !== "normal"
        ? 0.95
        : dimmed
          ? 0.14
          : Math.max(0.32, Math.min(0.85, (link.strength || 0.5) + 0.2));

    const mat = new THREE.LineBasicMaterial({
      color: edgeColor,
      transparent: true,
      opacity: baseOpacity,
    });

    return new THREE.Line(geom, mat);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcId, tgtId, link.strength, link.type, edgeColor, edgeRole, dimmed]);

  useEffect(() => {
    return () => {
      if (lineObj) {
        lineObj.geometry.dispose();
        (lineObj.material as THREE.Material).dispose();
      }
    };
  }, [lineObj]);

  useLayoutEffect(() => {
    if (!lineObj || !src || !tgt) return;
    const posAttr = lineObj.geometry.getAttribute("position") as THREE.BufferAttribute;
    if (!posAttr) return;
    posAttr.setXYZ(0, src.position.x, src.position.y, src.position.z);
    posAttr.setXYZ(1, tgt.position.x, tgt.position.y, tgt.position.z);
    posAttr.needsUpdate = true;
    lineObj.geometry.computeBoundingSphere();
  });

  if (!lineObj || !src || !tgt) return null;

  // Directional arrowhead positioned 65% along source -> target
  const startV = new THREE.Vector3(src.position.x, src.position.y, src.position.z);
  const endV = new THREE.Vector3(tgt.position.x, tgt.position.y, tgt.position.z);
  const dir = new THREE.Vector3().subVectors(endV, startV);
  const dist = dir.length();

  let arrowPos: [number, number, number] | null = null;
  let arrowQuat: THREE.Quaternion | null = null;
  let midPos: [number, number, number] | null = null;

  if (dist > 4) {
    dir.normalize();
    const arrowV = new THREE.Vector3().lerpVectors(startV, endV, 0.65);
    arrowPos = [arrowV.x, arrowV.y, arrowV.z];
    arrowQuat = new THREE.Quaternion().setFromUnitVectors(UP_VECTOR, dir);
    const midV = new THREE.Vector3().lerpVectors(startV, endV, 0.5);
    midPos = [midV.x, midV.y + 4.5, midV.z];
  }

  const latencyMs = typeof link.latency_ms === "number" && Number.isFinite(link.latency_ms) ? link.latency_ms : 0;

  return (
    <group>
      <primitive object={lineObj} />
      {arrowPos && arrowQuat && (
        <mesh position={arrowPos} quaternion={arrowQuat}>
          <coneGeometry args={[edgeRole !== "normal" ? 2.4 : 1.7, edgeRole !== "normal" ? 6.0 : 4.5, 8]} />
          <meshBasicMaterial
            color={edgeColor}
            transparent
            opacity={edgeRole !== "normal" ? 0.95 : dimmed ? 0.16 : 0.72}
          />
        </mesh>
      )}
      {showLatency && midPos && latencyMs > 0 && (
        <EdgeLatencySprite latencyMs={latencyMs} position={midPos} accentColor={edgeColor} />
      )}
    </group>
  );
});

export interface CausalGraph3DProps {
  nodes: CausalNode[];
  links: CausalLink[];
  selectedNodeId: string | null;
  onNodeSelect: (id: string | null) => void;
  onNodeHover?: (id: string | null) => void;
  highlightedPathNodes?: Set<string>;
  upstreamNodes?: Set<string>;
  downstreamNodes?: Set<string>;
  rootCauseNodeId?: string | null;
  anomalyNodeIds?: Set<string>;
  ambiguityNodeIds?: Set<string>;
  showEdgeLatency?: boolean;
}

export function CausalGraph3D({
  nodes,
  links,
  selectedNodeId,
  onNodeSelect,
  onNodeHover,
  highlightedPathNodes,
  upstreamNodes,
  downstreamNodes,
  rootCauseNodeId,
  anomalyNodeIds,
  ambiguityNodeIds,
  showEdgeLatency = false,
}: CausalGraph3DProps) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const nodesMap = useMemo(() => {
    const map = new Map<string, CausalNode>();
    nodes.forEach((n) => map.set(n.id, n));
    return map;
  }, [nodes]);

  const handleHover = useCallback(
    (id: string | null) => {
      setHoveredNodeId(id);
      onNodeHover?.(id);
    },
    [onNodeHover]
  );

  const handleSelect = useCallback(
    (id: string) => onNodeSelect(id === selectedNodeId ? null : id),
    [onNodeSelect, selectedNodeId]
  );

  const hasFocusFilter =
    Boolean(selectedNodeId) || Boolean(highlightedPathNodes && highlightedPathNodes.size > 0);

  return (
    <group>
      {/* Links */}
      {links.map((link, idx) => {
        const srcId = typeof link.source === "object" ? (link.source as any).id : link.source;
        const tgtId = typeof link.target === "object" ? (link.target as any).id : link.target;

        let edgeRole: EdgeForensicRole = "normal";
        if (highlightedPathNodes?.has(srcId) && highlightedPathNodes?.has(tgtId)) {
          edgeRole = "path";
        } else if (
          selectedNodeId &&
          (tgtId === selectedNodeId ||
            (upstreamNodes?.has(srcId) && (upstreamNodes?.has(tgtId) || tgtId === selectedNodeId)))
        ) {
          edgeRole = "upstream";
        } else if (
          selectedNodeId &&
          (srcId === selectedNodeId ||
            (downstreamNodes?.has(tgtId) && (downstreamNodes?.has(srcId) || srcId === selectedNodeId)))
        ) {
          edgeRole = "downstream";
        }

        const dimmed = hasFocusFilter && edgeRole === "normal";
        const shouldShowLatency =
          showEdgeLatency || edgeRole !== "normal";

        return (
          <LinkLine
            key={`link-${srcId}-${tgtId}-${idx}`}
            link={link}
            nodesMap={nodesMap}
            edgeRole={edgeRole}
            dimmed={dimmed}
            showLatency={shouldShowLatency}
          />
        );
      })}

      {/* Nodes */}
      {nodes.map((node) => {
        const isSelected = node.id === selectedNodeId;
        const isRootSuspect = Boolean(rootCauseNodeId && node.id === rootCauseNodeId);
        let role: NodeForensicRole = "normal";
        if (isSelected) role = "selected";
        else if (highlightedPathNodes?.has(node.id)) role = isRootSuspect ? "root" : "path";
        else if (isRootSuspect) role = "root";
        else if (upstreamNodes?.has(node.id)) role = "upstream";
        else if (downstreamNodes?.has(node.id)) role = "downstream";

        const dimmed = hasFocusFilter && role === "normal";

        return (
          <NodeMesh
            key={node.id}
            node={node}
            isSelected={isSelected}
            isHovered={node.id === hoveredNodeId}
            role={role}
            isRootSuspect={isRootSuspect}
            hasAnomaly={Boolean(anomalyNodeIds?.has(node.id))}
            hasAmbiguity={Boolean(ambiguityNodeIds?.has(node.id))}
            dimmed={dimmed}
            onSelect={handleSelect}
            onHover={handleHover}
          />
        );
      })}
    </group>
  );
}
