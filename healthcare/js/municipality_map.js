import { geoCentroid, geoMercator, geoPath, group, select, zoom, zoomIdentity } from "d3";
import { buffer } from "@turf/buffer";
import { union } from "@turf/union";
import { normalizeWinding } from "./data.js";

const WIDTH = 800;
const HEIGHT = 800;
const BUFFER_KM = [1, 2, 3];

/** Sector map with one dot per practice location. */
export function createMunicipalityMap(container, { sectors, onSelect, onSector }) {
  const all = { type: "FeatureCollection", features: sectors };
  const projection = geoMercator().fitExtent(
    [
      [10, 70],
      [WIDTH - 10, HEIGHT - 10],
    ],
    all,
  );
  const path = geoPath(projection);

  const svg = select(container)
    .append("svg")
    .attr("class", "map__svg")
    .attr("viewBox", `0 0 ${WIDTH} ${HEIGHT}`)
    .attr("role", "group")
    .attr("aria-label", "Carte des adresses des praticiens");
  const viewport = svg.append("g");

  const areas = viewport.selectAll("path.sector").data(sectors).join("path").attr("class", "sector").attr("d", path);
  areas.append("title");
  areas.on("click", (event, d) => onSector(d.properties.id));

  // Fine lines at a fixed distance from the municipality.
  const municipality = union({ type: "FeatureCollection", features: sectors.filter((s) => s.properties.inside) });
  const buffers = BUFFER_KM.map((km) => {
    const feature = buffer(municipality, km, { units: "kilometers", steps: 16 });
    normalizeWinding(feature);
    // Northernmost point of the line, where its label goes.
    const rings = feature.geometry.type === "Polygon" ? feature.geometry.coordinates : feature.geometry.coordinates.flat();
    const top = rings.flat().reduce((a, b) => (b[1] > a[1] ? b : a));
    return { km, feature, top: projection(top) };
  });
  viewport
    .selectAll("path.buffer")
    .data(buffers)
    .join("path")
    .attr("class", "buffer")
    .attr("d", (d) => path(d.feature));
  const bufferLabels = viewport
    .selectAll("text.buffer-label")
    .data(buffers)
    .join("text")
    .attr("class", "town buffer-label")
    .attr("transform", (d) => `translate(${d.top})`)
    .text((d) => `${d.km} km`);

  // Boundary of the municipality: edges used by only one of its sectors.
  const edges = new Map();
  for (const { geometry, properties } of sectors) {
    if (!properties.inside) continue;
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    for (const ring of polygons.flat()) {
      for (let i = 1; i < ring.length; i++) {
        const edge = [ring[i - 1], ring[i]];
        const key = edge
          .map((c) => c.map((v) => v.toFixed(6)).join())
          .sort()
          .join(" ");
        edges.set(key, edges.has(key) ? null : edge);
      }
    }
  }
  viewport
    .append("path")
    .attr("class", "boundary")
    .attr(
      "d",
      [...edges.values()]
        .filter(Boolean)
        .map(([a, b]) => `M${projection(a)}L${projection(b)}`)
        .join(""),
    );

  const sectorOutline = viewport.append("path").attr("class", "sector-outline");

  // Names of the neighbouring municipalities, to help orientation.
  const neighbours = group(
    sectors.filter((s) => !s.properties.inside),
    (s) => s.properties.town,
  );
  const towns = viewport
    .selectAll("text.neighbour")
    .data([...neighbours])
    .join("text")
    .attr("class", "town neighbour")
    .attr(
      "transform",
      ([, features]) => `translate(${projection(geoCentroid({ type: "FeatureCollection", features }))})`,
    )
    .text(([town]) => town);

  const dots = viewport.append("g");
  let scale = 1;
  const ring = viewport.append("circle").attr("class", "ring");
  let selected = null;
  const radius = (d) => 4 + Math.sqrt(d.total);

  // Dots and labels keep the same on-screen size at every zoom level.
  function resize() {
    towns.style("font-size", `${14 / scale}px`).style("stroke-width", 3 / scale);
    bufferLabels.style("font-size", `${12 / scale}px`).style("stroke-width", 3 / scale);
    dots.selectAll("circle").attr("r", (d) => radius(d) / scale);
    ring.attr("display", selected ? null : "none");
    if (selected) {
      const [x, y] = projection(selected.lonLat);
      ring
        .attr("cx", x)
        .attr("cy", y)
        .attr("r", (radius(selected) + 5) / scale);
    }
  }

  const behavior = zoom()
    .scaleExtent([1, 14])
    .translateExtent([
      [0, 0],
      [WIDTH, HEIGHT],
    ])
    .on("zoom", ({ transform }) => {
      scale = transform.k;
      viewport.attr("transform", transform);
      resize();
    });
  svg.call(behavior);
  svg.on("click", (event) => {
    if (event.target === svg.node()) onSector(null);
  });
  resize();

  return {
    setFill(color, title) {
      areas.attr("fill", (d) => color(d));
      areas.select("title").text(title);
    },
    setPlaces(places) {
      const circles = dots
        .selectAll("circle")
        .data(places, (d) => d.key)
        .join("circle")
        .attr("class", "practice")
        .classed("practice--secondary", (d) => d.secondary)
        .attr("cx", (d) => projection(d.lonLat)[0])
        .attr("cy", (d) => projection(d.lonLat)[1])
        .attr("fill", (d) => d.color)
        .on("click", (event, d) => onSelect(d.key));
      circles
        .selectAll("title")
        .data((d) => [d])
        .join("title")
        .text((d) => `${d.address}\n${d.meta}`);
      resize();
    },
    selectSector(id) {
      const sector = sectors.find((s) => s.properties.id === id);
      sectorOutline.attr("d", sector ? path(sector) : null);
    },
    select(place, center) {
      selected = place ?? null;
      resize();
      if (!place || !center) return;
      const [x, y] = projection(place.lonLat);
      const k = Math.max(scale, 3);
      svg.call(behavior.transform, zoomIdentity.translate(WIDTH / 2 - k * x, HEIGHT / 2 - k * y).scale(k));
    },
    zoomBy: (factor) => svg.call(behavior.scaleBy, factor),
    reset: () => svg.call(behavior.transform, zoomIdentity),
  };
}
