import { AsmeLinearizationResult, ExtremeTupleRow, HistogramSummary } from './caeHelpers.js';
import { LineSample } from './filters.js';

export const COLORMAP_CHOICES = [
  'Cool to Warm',
  'Cool to Warm (Extended)',
  'Blue to Red Rainbow',
  'Turbo',
  'Rainbow Desaturated',
  'Viridis (matplotlib)',
  'Plasma (matplotlib)',
  'Inferno (matplotlib)',
  'jet',
  'Grayscale',
];

export function buildWebviewShellHtml(): string {
  return `
      <div id="fw-root" class="fw-root">
        <header class="fw-topbar">
          <div class="fw-title-group">
            <button id="btn-toggle-sidebar" class="fw-btn" title="Toggle Controls Sidebar">Controls</button>
            <span id="lbl-filename" class="fw-filename">FEM 3D Viewer</span>
            <span id="lbl-solver" class="fw-badge">VTK</span>
            <span id="lbl-stats" class="fw-stats"></span>
          </div>
          <div class="fw-actions">
            <button id="btn-probe" class="fw-btn" title="Salome Node Info — highlight & inspect Mesh Node [P]">Node Info</button>
            <button id="btn-elem-info" class="fw-btn" title="Salome Element Info — highlight & inspect Mesh Element [E]">Elem Info</button>
            <button id="btn-measure" class="fw-btn" title="Measure Node-to-Node distance with 3D glowing markers [M]">Measure</button>
            <button id="btn-minmax" class="fw-btn" title="Show 3D Min/Max pins">Min/Max</button>
            <button id="btn-plot-line" class="fw-btn" title="Plot Over Line or Over Time profile">Plot</button>
            <button id="btn-table" class="fw-btn" title="Top-25 Extreme Nodes/Cells SpreadSheet">Table</button>
            <button id="btn-compare" class="fw-btn" title="Side-by-side Split Compare & Diff (B - A)">Compare</button>
            <div class="fw-menu-popover">
              <button id="btn-screenshot" class="fw-btn" title="Export viewport or report PNG">PNG ▾</button>
              <div id="screenshot-menu" class="fw-menu-list hidden">
                <button id="btn-shot-1x" class="fw-btn">Capture Current View (PNG)</button>
                <button id="btn-shot-report" class="fw-btn">Report 2x (White BG + Legend)</button>
                <button id="btn-shot-4x" class="fw-btn">Report 4x Ultra-HD (White BG + Legend)</button>
                <button id="btn-shot-alpha" class="fw-btn">Report 2x (Transparent BG)</button>
                <button id="btn-export-report-csv" class="fw-btn">Export Technical Report (CSV)</button>
                <button id="btn-record-webm" class="fw-btn">Record Animation (WebM)</button>
              </div>
            </div>
            <button id="btn-reset-cam" class="fw-btn" title="Fit / Reset Camera [F / R]">Reset View</button>
            <button id="btn-focus-hud" class="fw-btn" title="Toggle Focus HUD [H]">Focus</button>
            <button id="btn-reload" class="fw-btn" title="Reload file">Reload</button>
          </div>
        </header>

        <div class="fw-main">
          <aside id="sidebar" class="fw-sidebar">
            <div id="warnings-box"></div>

            <div class="fw-tab-bar" role="tablist">
              <button class="fw-tab-btn active" data-tab="all">All</button>
              <button class="fw-tab-btn" data-tab="model">Model</button>
              <button class="fw-tab-btn" data-tab="color">Color</button>
              <button class="fw-tab-btn" data-tab="filters">Filters</button>
              <button id="tab-btn-gmsh" class="fw-tab-btn" data-tab="gmsh" style="display:none">Gmsh</button>
            </div>

            <div id="gmsh-section" class="fw-section" data-cat="gmsh" style="display:none">
              <div class="fw-section-title">Gmsh Desktop Studio</div>
              <div class="fw-gmsh-grid">
                <button id="btn-gmsh-1d" class="fw-btn">1D</button>
                <button id="btn-gmsh-2d" class="fw-btn">2D</button>
                <button id="btn-gmsh-3d" class="fw-btn">3D</button>
                <button id="btn-gmsh-refine" class="fw-btn">Refine</button>
              </div>
              <div class="fw-row">
                <label><input id="chk-gmsh-recombine" type="checkbox" /> Recombine Quad/Hex</label>
              </div>
              <div class="fw-row">
                <label><input id="chk-gmsh-autoremesh" type="checkbox" /> Auto-Remesh on Save</label>
              </div>
              <div class="fw-row">
                <label>Order</label>
                <select id="sel-gmsh-order" class="fw-select">
                  <option value="1" selected>1st Order (Linear)</option>
                  <option value="2">2nd Order (Quadratic)</option>
                </select>
              </div>
              <div class="fw-row">
                <label>Size Factor</label>
                <input id="inp-gmsh-size" class="fw-input" type="number" step="0.1" min="0.1" max="10" value="1.0" />
              </div>
              <div class="fw-row">
                <label>2D Algo</label>
                <select id="sel-gmsh-algo2d" class="fw-select">
                  <option value="6" selected>Frontal-Delaunay</option>
                  <option value="5">Delaunay</option>
                  <option value="1">MeshAdapt</option>
                  <option value="2">Automatic</option>
                </select>
              </div>
              <div class="fw-row">
                <label>3D Algo</label>
                <select id="sel-gmsh-algo3d" class="fw-select">
                  <option value="1" selected>Delaunay</option>
                  <option value="10">HXT (Parallel)</option>
                  <option value="4">Frontal</option>
                </select>
              </div>
              <div class="fw-row">
                <label>Smoothing</label>
                <input id="inp-gmsh-smooth" class="fw-input" type="number" min="0" max="50" step="1" value="0" title="Laplace 2D smoothing iterations" />
              </div>
              <div class="fw-row">
                <label><input id="chk-gmsh-curvature" type="checkbox" /> Curvature Sizing</label>
              </div>
              <div class="fw-row">
                <label>Optimize</label>
                <select id="sel-gmsh-optimize" class="fw-select">
                  <option value="none" selected>None</option>
                  <option value="Netgen">Netgen (3D)</option>
                  <option value="HighOrder">HighOrder (P2)</option>
                </select>
              </div>
              <div class="fw-row">
                <label><input id="chk-cad-curves" type="checkbox" checked /> CAD Curves</label>
                <label><input id="chk-cad-points" type="checkbox" checked /> CAD Pts</label>
              </div>
              <div class="fw-row">
                <button id="btn-gmsh-pick-cad" class="fw-btn" style="width:100%" title="Click a surface in 3D view to inspect its CAD Tag and insert Physical Group / MeshSize into .geo/.py">Pick CAD Surface Tag</button>
              </div>
              <div id="gmsh-cad-inspector" class="fw-entity-card hidden"></div>
              <div id="gmsh-entities-list" class="fw-gmsh-entities"></div>
              <div class="fw-row">
                <select id="sel-gmsh-export" class="fw-select">
                  <option value="med">.med (Code_Aster)</option>
                  <option value="vtu">.vtu (ParaView)</option>
                  <option value="msh">.msh (Gmsh)</option>
                  <option value="inp">.inp (Abaqus)</option>
                  <option value="stl">.stl (Surface)</option>
                </select>
                <button id="btn-gmsh-export" class="fw-btn">Export</button>
              </div>
            </div>

            <div id="quality-section" class="fw-section" data-cat="model" style="display:none">
              <div id="quality-section-title" class="fw-section-title">Mesh Quality &amp; Topology</div>
              <div id="quality-metrics-wrap" class="fw-stack">
                <div class="fw-triple-grid">
                  <button id="btn-gmsh-q-sicn" class="fw-btn">SICN</button>
                  <button id="btn-gmsh-q-gamma" class="fw-btn">Gamma</button>
                  <button id="btn-gmsh-q-ar" class="fw-btn">AR</button>
                </div>
                <div class="fw-row">
                  <button id="btn-isolate-bad-q" class="fw-btn" style="width:100%">Isolate Bad (SICN &lt; 0.2)</button>
                </div>
                <svg id="quality-histogram" class="fw-quality-hist" viewBox="0 0 220 54"></svg>
                <div id="gmsh-quality-summary" class="fw-quality-summary"></div>
              </div>
              <div class="fw-row">
                <button id="btn-free-edges" class="fw-btn" title="Highlight open free boundary and non-manifold edges">Free Edges</button>
                <span id="lbl-topo-status" class="fw-status-badge">—</span>
              </div>
            </div>

            <details id="acc-smesh-info" class="fw-accordion" data-cat="model" open>
              <summary>Mesh Information (SMESH)</summary>
              <div class="fw-accordion-body">
                <div id="smesh-info-table" class="fw-smesh-info-table"></div>
              </div>
            </details>

            <details id="acc-smesh-quality" class="fw-accordion" data-cat="model">
              <summary>Mesh Quality / Controls (SMESH)</summary>
              <div class="fw-accordion-body">
                <div class="fw-row" style="gap:4px;flex-wrap:wrap;margin-bottom:6px">
                  <span style="font-size:10px;opacity:0.8">Color 3D:</span>
                  <button type="button" class="fw-btn smesh-qual-btn" data-qmetric="aspectRatio" title="Color elements by Aspect Ratio">AR</button>
                  <button type="button" class="fw-btn smesh-qual-btn" data-qmetric="minAngle" title="Color elements by Minimum Interior Angle (°)">Min°</button>
                  <button type="button" class="fw-btn smesh-qual-btn" data-qmetric="skewness" title="Color elements by Equiangular Skewness (0..1)">Skew</button>
                  <button type="button" class="fw-btn smesh-qual-btn" data-qmetric="area" title="Color elements by Face Area">Area</button>
                  <button type="button" class="fw-btn smesh-qual-btn active" data-qmetric="off" title="Restore normal field coloring">Off</button>
                </div>
                <div id="smesh-quality-table" class="fw-smesh-info-table"></div>
              </div>
            </details>

            <div id="groups-section" class="fw-section" data-cat="model" style="display:none">
              <div class="fw-groups-header">
                <div class="fw-section-title">SMESH Groups &amp; Sets</div>
                <div class="fw-actions" style="gap:4px">
                  <span id="lbl-groups-summary" class="fw-status-badge">All</span>
                  <button id="btn-groups-clear" class="fw-btn hidden" title="Clear selected groups and show full mesh">Clear</button>
                </div>
              </div>
              <div id="bc-load-bar" class="fw-row" style="display:none">
                <label><input id="chk-bc-symbols" type="checkbox" checked /> BC/Load 3D</label>
                <span id="bc-load-badge" class="fw-status-badge"></span>
              </div>
              <div id="group-node-opt-row" class="fw-row" style="display:none">
                <label title="Also isolate elements touching selected Node groups"><input id="chk-group-isolate-nodes" type="checkbox" /> Isolate Node Cells</label>
              </div>
              <input id="inp-group-filter" class="fw-input hidden" type="search" placeholder="Filter groups (Ctrl+click / click multi)..." />
              <div id="group-chips" class="fw-group-chips"></div>
              <div id="group-integral-bar" class="fw-entity-card hidden" style="margin-top:6px;font-size:10px;line-height:1.45"></div>
            </div>

            <details class="fw-accordion" data-cat="color" open>
              <summary>Coloring &amp; Engineering Scale</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label>Field</label>
                  <select id="sel-field" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Comp</label>
                  <select id="sel-comp" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Palette</label>
                  <select id="sel-cmap" class="fw-select"></select>
                </div>
                <div class="fw-range-pair">
                  <select id="sel-cmap-bands" class="fw-select" title="Colorbar contour bands">
                    <option value="256" selected>Smooth</option>
                    <option value="8">8 Bands</option>
                    <option value="12">12 Bands</option>
                    <option value="16">16 Bands</option>
                  </select>
                  <select id="sel-cmap-scale" class="fw-select" title="Color mapping scale">
                    <option value="linear" selected>Linear</option>
                    <option value="log10">Log10</option>
                  </select>
                </div>
                <div class="fw-row">
                  <label>Unit</label>
                  <input id="inp-color-unit" class="fw-input" type="text" placeholder="Auto (e.g. MPa, mm)" />
                </div>
                <div class="fw-row">
                  <label><input id="chk-autorange" type="checkbox" checked /> Auto Range</label>
                  <button id="btn-reset-range" class="fw-btn" title="Fit range to full min/max">Fit</button>
                  <button id="btn-range-p98" class="fw-btn" title="Clip singular stress outliers to 2%–98% percentile">P98</button>
                  <button id="btn-range-sym" class="fw-btn" title="Zero-center symmetric range (-M, +M)">±Sym</button>
                </div>
                <div class="fw-range-pair">
                  <input id="inp-min" class="fw-input" type="number" step="any" placeholder="Min" disabled />
                  <input id="inp-max" class="fw-input" type="number" step="any" placeholder="Max" disabled />
                </div>
                <div class="fw-row">
                  <label title="Highlight values above Yield / Allowable Limit in red"><input id="chk-yield-clamp" type="checkbox" /> Yield Cap (Re)</label>
                  <input id="inp-yield-limit" class="fw-input" type="number" step="any" value="250" style="width:92px" />
                </div>
              </div>
            </details>

            <details class="fw-accordion" data-cat="color">
              <summary>Representation &amp; Display</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label>Style [W]</label>
                  <select id="sel-repr" class="fw-select">
                    <option value="surfaceEdges">Surface + Edges</option>
                    <option value="surface">Surface</option>
                    <option value="wireframe">Wireframe</option>
                    <option value="points">Points</option>
                  </select>
                </div>
                <div class="fw-row">
                  <label>Opacity</label>
                  <input id="rng-opacity" type="range" min="0.1" max="1" step="0.05" value="1" />
                </div>
                <div class="fw-row">
                  <label>Shrink <span id="lbl-shrink">1.00</span></label>
                  <input id="rng-shrink" type="range" min="0.6" max="1" step="0.05" value="1" title="Shrink elements toward centroid to inspect interior connectivity" />
                </div>
                <div class="fw-row">
                  <label title="Suppress mesh edge overlay during mouse drag for smoother orbit on 50k+ meshes"><input id="chk-lod" type="checkbox" /> Fast Orbit</label>
                  <label title="Show unsmoothed Code_Aster ELGA Gauss points"><input id="chk-elga-cloud" type="checkbox" /> ELGA Points</label>
                </div>
                <div class="fw-row">
                  <label title="Subdivide 2nd-order curved element faces (TRIA6/QUAD8/QUAD9/TET10/HEX20/WEDGE15/PYR13/HEX27)"><input id="chk-subdivide-quad" type="checkbox" /> Smooth Order-2</label>
                </div>
                <div class="fw-row">
                  <label title="Toggle wireframe bounding box around dataset"><input id="chk-outline" type="checkbox" /> Outline</label>
                  <button id="btn-save-view" class="fw-btn" title="Save .fwb-view.json bookmark">Save View</button>
                  <button id="btn-load-view" class="fw-btn" title="Load .fwb-view.json bookmark">Load View</button>
                </div>
                <div class="fw-row">
                  <label>Backdrop</label>
                  <select id="sel-bg" class="fw-select">
                    <option value="slate">Slate Dark</option>
                    <option value="navy">Deep Blue</option>
                    <option value="light">Engineering Light</option>
                  </select>
                </div>
                <div class="fw-row">
                  <label>Mouse</label>
                  <select id="sel-mouse-preset" class="fw-select" title="Left/Middle/Right orbit/pan/zoom convention">
                    <option value="paraview" selected>ParaView / VTK</option>
                    <option value="gmsh">Gmsh (L:Rot, R:Pan, M:Zoom)</option>
                    <option value="abaqus">Abaqus/ANSYS (M:Rot, R:Pan)</option>
                    <option value="macTrackpad">Mac Trackpad (Pinch Zoom)</option>
                  </select>
                </div>
              </div>
            </details>

            <details id="acc-warp" class="fw-accordion" data-cat="filters">
              <summary>Filter: Warp By Vector</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label><input id="chk-deform" type="checkbox" /> Enable Warp</label>
                  <label title="Show translucent undeformed wireframe underneath deformed mesh"><input id="chk-undeformed-ghost" type="checkbox" /> Ghost</label>
                </div>
                <div class="fw-row">
                  <label>Vector</label>
                  <select id="sel-deform-field" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Scale</label>
                  <input id="inp-deform-scale" class="fw-input" type="number" step="any" value="1" />
                </div>
                <div class="fw-row" style="gap:3px;flex-wrap:wrap">
                  <button class="fw-btn fw-warp-preset" data-scale="0" title="Disable deformation">0x</button>
                  <button class="fw-btn fw-warp-preset" data-scale="1" title="True 1:1 physical scale">1x</button>
                  <button class="fw-btn fw-warp-preset" data-scale="auto" title="Auto-scale to 10% of model diagonal">Auto</button>
                  <button class="fw-btn fw-warp-preset" data-scale="10" title="10x amplification">10x</button>
                  <button class="fw-btn fw-warp-preset" data-scale="100" title="100x amplification">100x</button>
                </div>
                <div class="fw-row">
                  <label title="Animate sinusoidal +/- mode shape oscillation"><input id="chk-warp-harmonic" type="checkbox" /> Mode Sin(ωt)</label>
                  <button id="btn-warp-play" class="fw-btn" disabled>Animate Mode</button>
                </div>
              </div>
            </details>

            <details id="acc-thresh" class="fw-accordion" data-cat="filters">
              <summary>Filter: Threshold</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label><input id="chk-thresh" type="checkbox" /> Enable Threshold</label>
                  <button id="btn-thresh-fit" class="fw-btn">Fit</button>
                </div>
                <div class="fw-range-pair">
                  <input id="inp-thresh-min" class="fw-input" type="number" step="any" placeholder="Lower" />
                  <input id="inp-thresh-max" class="fw-input" type="number" step="any" placeholder="Upper" />
                </div>
              </div>
            </details>

            <details id="acc-slice" class="fw-accordion" data-cat="filters">
              <summary>Filter: Clip / Solid Slice</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label>Mode</label>
                  <select id="sel-slice-mode" class="fw-select">
                    <option value="off">Off</option>
                    <option value="clip">Clip Surface</option>
                    <option value="slice">Surface Contour Cut</option>
                    <option value="volumeSlice">Volume Cross-Section (Python)</option>
                  </select>
                </div>
                <div id="slice-sub-controls" class="hidden">
                  <div class="fw-row">
                    <label>Plane</label>
                    <select id="sel-slice-axis" class="fw-select">
                      <option value="x">Normal X (1,0,0)</option>
                      <option value="y">Normal Y (0,1,0)</option>
                      <option value="z" selected>Normal Z (0,0,1)</option>
                      <option value="diag">Diagonal (1,0,1)</option>
                      <option value="custom">Custom Normal</option>
                    </select>
                  </div>
                  <div id="slice-custom-normal-row" class="fw-triple-grid hidden">
                    <input id="inp-slice-nx" class="fw-input" type="number" step="0.1" value="0" title="Normal X" />
                    <input id="inp-slice-ny" class="fw-input" type="number" step="0.1" value="0" title="Normal Y" />
                    <input id="inp-slice-nz" class="fw-input" type="number" step="0.1" value="1" title="Normal Z" />
                  </div>
                  <div class="fw-row">
                    <label>Offset</label>
                    <input id="rng-slice-pos" type="range" min="0" max="100" value="50" />
                  </div>
                  <div class="fw-row">
                    <label><input id="chk-slice-preview" type="checkbox" checked /> Show Gizmo</label>
                    <label><input id="chk-slice-flip" type="checkbox" /> Flip</label>
                  </div>
                </div>
              </div>
            </details>

            <details id="acc-glyph" class="fw-accordion" data-cat="filters">
              <summary>Filter: 3D Vector Glyphs</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label><input id="chk-glyph" type="checkbox" /> Show Arrows</label>
                </div>
                <div class="fw-row">
                  <label>Vector</label>
                  <select id="sel-glyph-field" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Stride</label>
                  <input id="inp-glyph-stride" class="fw-input" type="number" min="1" max="100" value="2" />
                </div>
                <div class="fw-row">
                  <label>Scale</label>
                  <input id="inp-glyph-scale" class="fw-input" type="number" step="any" value="1" />
                </div>
              </div>
            </details>

            <details id="acc-calc" class="fw-accordion" data-cat="filters">
              <summary>Filter: Calculator</summary>
              <div class="fw-accordion-body">
                <input id="inp-calc-name" class="fw-input" type="text" placeholder="Result name (e.g. Disp_mm)" />
                <input id="inp-calc-expr" class="fw-input" type="text" placeholder="Formula: mag(DEPL) * 1000" />
                <div class="fw-row">
                  <button id="btn-calc-apply" class="fw-btn" style="width:100%">Compute Derived Field</button>
                </div>
                <div id="calc-error" style="color:#fca5a5;font-size:10px;"></div>
              </div>
            </details>
          </aside>

          <div id="sidebar-resizer" class="fw-resizer" title="Drag to resize sidebar"></div>

          <div class="fw-viewport-stage">
            <div id="viewport" class="fw-viewport"></div>
            <canvas id="id-overlay-canvas" class="fw-id-overlay"></canvas>

            <button id="btn-exit-focus" class="fw-focus-pill hidden">Exit Focus [H]</button>

            <div id="smesh-strip" class="fw-smesh-strip" title="SMESH Quick Display Mode">
              <button type="button" class="fw-btn smesh-repr-btn" data-repr="surface" title="Shading (Surface)">Shading</button>
              <button type="button" class="fw-btn smesh-repr-btn active" data-repr="surfaceEdges" title="Shading + Mesh Edges">Edges</button>
              <button type="button" class="fw-btn smesh-repr-btn" data-repr="wireframe" title="Wireframe">Wire</button>
              <button type="button" class="fw-btn smesh-repr-btn" data-repr="points" title="Nodes (Points)">Nodes</button>
              <button type="button" id="btn-smesh-shrink" class="fw-btn" title="Toggle SMESH Element Shrink (0.85)">Shrink</button>
              <button type="button" id="btn-num-nodes" class="fw-btn" title="Show Node Numbering / IDs (1-based) on 3D mesh">#N</button>
              <button type="button" id="btn-num-elems" class="fw-btn" title="Show Element Numbering / IDs (1-based) on 3D mesh">#E</button>
            </div>

            <div id="viewcube" class="fw-viewcube" title="Quick Camera Views">
              <button type="button" class="fw-btn cam-preset fw-viewcube-iso" data-view="iso">Iso [6]</button>
              <button type="button" class="fw-btn cam-preset" data-view="x">+X</button>
              <button type="button" class="fw-btn cam-preset" data-view="-x">-X</button>
              <button type="button" class="fw-btn cam-preset" data-view="y">+Y</button>
              <button type="button" class="fw-btn cam-preset" data-view="-y">-Y</button>
              <button type="button" class="fw-btn cam-preset" data-view="z">+Z</button>
              <button type="button" class="fw-btn cam-preset" data-view="-z">-Z</button>
              <button type="button" id="btn-proj-mode" class="fw-btn" title="Toggle 2D Orthographic (Parallel) / 3D Perspective Projection [O]">3D</button>
              <button type="button" id="btn-axes" class="fw-btn active" title="Toggle 3D Axes Triad">Axes</button>
            </div>

            <div id="pin-layer" class="fw-pin-layer">
              <div id="pin-max" class="fw-pin max hidden"></div>
              <div id="pin-min" class="fw-pin min hidden"></div>
            </div>
          </div>

          <div id="compare-pane" class="fw-compare-pane hidden">
            <div class="fw-compare-header">
              <strong id="lbl-compare-title">Compare (B)</strong>
              <div class="fw-actions">
                <label><input id="chk-compare-link" type="checkbox" checked /> Link Cam</label>
                <label title="Compute (B - A) when meshes share node/cell count"><input id="chk-compare-diff" type="checkbox" /> Diff (B−A)</label>
                <button id="btn-compare-close" class="fw-btn">Close</button>
              </div>
            </div>
            <div id="compare-viewport" class="fw-compare-viewport"></div>
          </div>

          <div id="probe-card" class="fw-probe-card hidden"></div>
          <div id="measure-card" class="fw-measure-card hidden"></div>

          <div id="colorbar" class="fw-colorbar hidden">
            <div id="cb-title" class="fw-colorbar-title"></div>
            <div id="cb-sub" class="fw-colorbar-sub"></div>
            <div class="fw-colorbar-body">
              <canvas id="cb-canvas" width="18" height="140"></canvas>
              <div class="fw-colorbar-ticks">
                <span id="cb-max">1</span>
                <span id="cb-mid">0.5</span>
                <span id="cb-min">0</span>
              </div>
            </div>
          </div>

          <div id="status-overlay" class="fw-overlay-status">
            <div id="status-text">Waiting for FEM mesh data...</div>
          </div>
        </div>

        <section id="chart-drawer" class="fw-chart-drawer hidden">
          <div class="fw-chart-header">
            <strong id="chart-title">Plot Over Line</strong>
            <div class="fw-actions">
              <select id="sel-plot-axis" class="fw-select" style="width:145px">
                <option value="x">Centerline X</option>
                <option value="y">Centerline Y</option>
                <option value="z">Centerline Z</option>
                <option value="picked">Picked A → B Line</option>
                <option value="overTime">Point Over Time</option>
              </select>
              <label style="font-size:11px;display:inline-flex;align-items:center;gap:4px" title="Linearize the currently plotted scalar profile along the line into Membrane (Pm), Bending (Pb), and Peak (F) (ASME VIII Div.2 scalar SCL)"><input id="chk-asme-scl" type="checkbox" /> ASME SCL</label>
              <button id="btn-export-csv" class="fw-btn">Export CSV</button>
              <button id="btn-close-chart" class="fw-btn">Close</button>
            </div>
          </div>
          <div id="asme-scl-bar" class="hidden" style="padding:3px 10px;font-size:11px;font-family:monospace;color:#fcd34d;background:rgba(245,158,11,0.12);border-bottom:1px solid rgba(245,158,11,0.28);"></div>
          <svg id="chart-svg" class="fw-chart-svg" viewBox="0 0 640 120" preserveAspectRatio="none"></svg>
        </section>

        <section id="table-drawer" class="fw-table-drawer hidden">
          <div class="fw-chart-header">
            <strong id="table-title">SpreadSheet View (Top-25 Extremes)</strong>
            <div class="fw-actions">
              <button id="btn-table-csv" class="fw-btn">Export CSV</button>
              <button id="btn-close-table" class="fw-btn">Close</button>
            </div>
          </div>
          <table class="fw-extreme-table">
            <thead>
              <tr><th>#</th><th>Tuple ID</th><th>Value</th><th>Coordinates (X, Y, Z)</th></tr>
            </thead>
            <tbody id="extreme-table-body"></tbody>
          </table>
        </section>

        <footer id="timebar" class="fw-timebar hidden">
          <button id="btn-prev-step" class="fw-btn">Prev</button>
          <button id="btn-play" class="fw-btn" title="Play/Pause [Space]">Play</button>
          <button id="btn-next-step" class="fw-btn">Next</button>
          <input id="rng-step" type="range" min="0" max="0" value="0" style="flex:1" />
          <span id="lbl-time" class="fw-time-label">Step 0</span>
          <label title="Loop back and forth across steps"><input id="chk-time-bounce" type="checkbox" /> Bounce</label>
          <label title="Lock colorbar Min/Max across all timesteps"><input id="chk-global-range" type="checkbox" /> Global Range</label>
          <select id="sel-fps" class="fw-select" style="width:74px">
            <option value="1">1 fps</option>
            <option value="2" selected>2 fps</option>
            <option value="5">5 fps</option>
            <option value="10">10 fps</option>
          </select>
          <button id="btn-time-record" class="fw-btn" title="Record viewport animation to WebM video">Rec WebM</button>
        </footer>
      </div>
    `;
}

export function renderLineProfileSvg(
  samples: LineSample[],
  formatNum: (n: number) => string,
  scl?: AsmeLinearizationResult | null
): string {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of samples) {
    if (!Number.isFinite(pt.value)) continue;
    if (pt.value < minY) minY = pt.value;
    if (pt.value > maxY) maxY = pt.value;
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return `<text x="320" y="64" text-anchor="middle" fill="#94a3b8" font-size="11" font-family="monospace">No finite mesh samples along line (void/gap)</text>`;
  }
  if (scl) {
    if (Number.isFinite(scl.linStart)) {
      if (scl.linStart < minY) minY = scl.linStart;
      if (scl.linStart > maxY) maxY = scl.linStart;
    }
    if (Number.isFinite(scl.linEnd)) {
      if (scl.linEnd < minY) minY = scl.linEnd;
      if (scl.linEnd > maxY) maxY = scl.linEnd;
    }
  }
  if (minY === maxY) maxY = minY + 1e-9;

  const maxS = samples[samples.length - 1].s || 1;
  const W = 640;
  const H = 120;
  const padL = 52;
  const padR = 14;
  const padT = 12;
  const padB = 20;

  const polyRuns: string[][] = [];
  let curRun: string[] = [];
  for (const pt of samples) {
    if (!Number.isFinite(pt.value)) {
      if (curRun.length > 0) {
        polyRuns.push(curRun);
        curRun = [];
      }
      continue;
    }
    const px = padL + (pt.s / maxS) * (W - padL - padR);
    const py = H - padB - ((pt.value - minY) / (maxY - minY)) * (H - padT - padB);
    curRun.push(`${px.toFixed(1)},${py.toFixed(1)}`);
  }
  if (curRun.length > 0) polyRuns.push(curRun);
  const polylinesSvg = polyRuns
    .map((run) => `<polyline fill="none" stroke="#38bdf8" stroke-width="2" points="${run.join(' ')}"/>`)
    .join('\n      ');

  let sclLineSvg = '';
  if (scl) {
    const xStart = padL + (samples[0].s / maxS) * (W - padL - padR);
    const yStart = H - padB - ((scl.linStart - minY) / (maxY - minY)) * (H - padT - padB);
    const yEnd = H - padB - ((scl.linEnd - minY) / (maxY - minY)) * (H - padT - padB);
    const yMem = H - padB - ((scl.membrane - minY) / (maxY - minY)) * (H - padT - padB);
    sclLineSvg = `
      <line x1="${xStart.toFixed(1)}" y1="${yMem.toFixed(1)}" x2="${W - padR}" y2="${yMem.toFixed(1)}" stroke="#94a3b8" stroke-width="1" stroke-dasharray="3,3"/>
      <line x1="${xStart.toFixed(1)}" y1="${yStart.toFixed(1)}" x2="${W - padR}" y2="${yEnd.toFixed(1)}" stroke="#f59e0b" stroke-width="2" stroke-dasharray="6,3"/>
    `;
  }

  return `
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      ${sclLineSvg}
      ${polylinesSvg}
      <text x="4" y="${padT + 8}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(maxY)}</text>
      <text x="4" y="${H - padB}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(minY)}</text>
      <text x="${padL}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">s=0</text>
      <text x="${W - 72}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">s=${formatNum(maxS)}</text>
    `;
}

export function renderTimeSeriesSvg(
  samples: Array<{ timeValue: number; value: number }>,
  formatNum: (n: number) => string
): string {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of samples) {
    if (s.value < minY) minY = s.value;
    if (s.value > maxY) maxY = s.value;
  }
  if (minY === maxY) maxY = minY + 1e-9;

  const W = 640;
  const H = 120;
  const padL = 52;
  const padR = 14;
  const padT = 12;
  const padB = 20;
  const t0 = samples[0].timeValue;
  const tEnd = samples[samples.length - 1].timeValue;
  const tSpan = tEnd > t0 ? tEnd - t0 : Math.max(1, samples.length - 1);

  const ptsCoords = samples.map((s, idx) => {
    const fracX = tEnd > t0 ? (s.timeValue - t0) / tSpan : idx / Math.max(1, samples.length - 1);
    const px = padL + fracX * (W - padL - padR);
    const py = H - padB - ((s.value - minY) / (maxY - minY)) * (H - padT - padB);
    return [px, py] as const;
  });
  const ptsAttr = ptsCoords.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
  const dots = ptsCoords
    .map(([px, py]) => `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="2.6" fill="#22c55e"/>`)
    .join('');

  return `
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      <polyline fill="none" stroke="#22c55e" stroke-width="2" points="${ptsAttr}"/>
      ${dots}
      <text x="4" y="${padT + 8}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(maxY)}</text>
      <text x="4" y="${H - padB}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(minY)}</text>
      <text x="${padL}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">t=${formatNum(t0)}</text>
      <text x="${W - 72}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">t=${formatNum(tEnd)}</text>
    `;
}

export function renderQualityHistogramSvg(hist: HistogramSummary): string {
  if (hist.bins.length === 0) return '';
  const W = 220;
  const H = 54;
  const padX = 4;
  const barW = (W - padX * 2) / hist.bins.length;
  const bars = hist.bins
    .map((b, idx) => {
      const bh = Math.max(2, b.frac * (H - 16));
      const x = padX + idx * barW + 1;
      const y = H - 12 - bh;
      const fill = b.to <= 0.2 ? '#ef4444' : b.to <= 0.4 ? '#f59e0b' : '#38bdf8';
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, barW - 2).toFixed(1)}" height="${bh.toFixed(1)}" fill="${fill}" rx="1"><title>[${b.from.toFixed(2)}, ${b.to.toFixed(2)}]: ${b.count}</title></rect>`;
    })
    .join('');
  return `${bars}<text x="4" y="${H - 2}" fill="#94a3b8" font-size="8" font-family="monospace">${hist.min.toFixed(2)}</text><text x="${W - 26}" y="${H - 2}" fill="#94a3b8" font-size="8" font-family="monospace">${hist.max.toFixed(2)}</text>`;
}

export function extremeRowsToCsv(_fieldName: string, rows: ExtremeTupleRow[]): string {
  return [
    'rank,id,value,x,y,z',
    ...rows.map((r, i) => `${i + 1},${r.id},${r.value},${r.xyz[0]},${r.xyz[1]},${r.xyz[2]}`),
  ].join('\n');
}
