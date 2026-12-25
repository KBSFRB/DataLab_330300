import Alpine from "alpinejs";
import { geoContains, group, interpolateYlGnBu, mean, scaleSequential, sum } from "d3";
import proj4 from "proj4";
import { MUNICIPALITY_FILES, PROFESSIONS } from "./config.js";
import { loadParquet, normalizeWinding } from "./data.js";
import { createMunicipalityMap } from "./municipality_map.js";
import { gradientCss } from "./scales.js";

// Belgian Lambert 2008 (EPSG:3812), the projection of the practitioner points.
const LAMBERT_2008 =
  "+proj=lcc +lat_0=50.797815 +lon_0=4.35921583333333 +lat_1=49.8333333333333 " +
  "+lat_2=51.1666666666667 +x_0=649328 +y_0=665262 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs";

/** `source` is the value of the `profession` column in the practitioner file. */
const LIST = [
  { key: "gp", source: "Médecin" },
  { key: "dentiste", source: "Dentiste" },
  { key: "kinesitherapeute", source: "Kinésithérapeute" },
  { key: "pharmacien", source: "Pharmacien" },
  { key: "sage_femme", source: "Sage-femme" },
  {
    key: "psychologue_clinicien",
    source: "Psychologue clinicien",
    label: "Psychologues cliniciens",
    countLabel: "psychologue clinicien",
    countLabelPlural: "psychologues cliniciens",
  },
].map((item) => ({ ...PROFESSIONS.find((p) => p.key === item.key), ...item }));

const STATUSES = [
  { key: "Conventionné", label: "Conventionnés", name: "Conventionné", color: "#1b3a8f" },
  { key: "Non-conventionné", label: "Non conventionnés", name: "Non conventionné", color: "#e8491d" },
  { key: "Partiellement conventionné", label: "Partiels", name: "Partiellement conventionné", color: "#e7298a" },
];
const MIXED = { key: "mixed", name: "Statuts différents à cette adresse", color: "#7b3294" };
const UNKNOWN = { key: "nan", name: "Convention non renseignée", color: "#6b7280" };

const number = (value, decimals = 0) =>
  value.toLocaleString("fr-BE", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

/** Describes how a score compares to a reference score, in percent. */
function compare(score, reference, referenceName) {
  const gap = Math.round((score / reference - 1) * 100);
  if (gap === 0) return `au niveau de ${referenceName}`;
  return `${Math.abs(gap)} % ${gap > 0 ? "au-dessus" : "en dessous"} de ${referenceName}`;
}

function createView() {
  let rows = [];
  let sectors = [];
  let map = null;
  let allPlaces = [];
  let national = [];
  let nisCode = "";

  return {
    status: "loading",
    message: "Chargement des données…",
    name: "",
    summary: "",
    professions: [],
    scope: { title: "", facts: "" },
    sectorId: null,
    professionKey: "gp",
    statusKey: "all",
    statusOptions: [],
    legendStatuses: [],
    fillKey: "population",
    legend: { title: "", gradient: "", min: "", max: "" },
    places: [],
    query: "",
    selectedKey: null,

    async init() {
      const params = new URLSearchParams(location.search);
      const nis = params.get("nis");
      if (!/^\d{5}$/.test(nis ?? "")) {
        this.fail("Aucune commune choisie. Ajoutez son code NIS à l’adresse, par exemple ?nis=11001.");
        return;
      }
      if (LIST.some((p) => p.key === params.get("profession"))) this.professionKey = params.get("profession");

      try {
        await this.load(nis);
      } catch (error) {
        console.error(error);
        this.fail(`Les données détaillées ne sont pas disponibles pour la commune ${nis}.`);
        return;
      }
      this.status = "ready";
      await this.$nextTick();
      map = createMunicipalityMap(this.$refs.map, {
        sectors,
        onSelect: (key) => {
          this.select(key);
          this.$refs.side.scrollTop = 0;
        },
        onSector: (id) => this.selectSector(id),
      });
      this.refresh();
      this.paint();
      this.$watch("professionKey", () => {
        this.statusKey = "all";
        this.refresh();
        this.paint();
      });
      this.$watch("statusKey", () => this.refresh());
      this.$watch("fillKey", () => this.paint());
    },

    fail(message) {
      this.status = "error";
      this.message = message;
    },

    async load(nis) {
      const files = MUNICIPALITY_FILES(nis);
      const [practitioners, sectorRows, ...belgian] = await Promise.all([
        loadParquet(files.practitioners),
        loadParquet(files.sectors),
        // Belgian figures, used only as a point of comparison.
        ...LIST.map((p) => (p.file ? loadParquet(p.file, ["id", "doctors_per_10000", "two_sfca_score"]) : null)),
      ]);

      sectors = sectorRows.map((row) => {
        const feature = {
          type: "Feature",
          geometry: row.geometry,
          properties: {
            ...row,
            geometry: undefined,
            inside: row.in_municipality,
            town: row.municipality_name,
            density: (Number(row.population) / row.area) * 1e6,
          },
        };
        normalizeWinding(feature);
        return feature;
      });
      national = belgian;
      nisCode = nis;
      const inside = sectors.filter((s) => s.properties.inside);
      this.name = inside[0].properties.town;
      this.summary = `Code NIS ${nis}`;

      rows = practitioners.map((row) => {
        const lonLat = proj4(LAMBERT_2008, "WGS84", row.geometry.coordinates);
        const sector = sectors.find((s) => geoContains(s, lonLat))?.properties;
        return {
          ...row,
          lonLat,
          count: Number(row.count),
          sector: sector?.id,
          inside: sector?.inside ?? false,
        };
      });
      this.describe();
    },

    /** Sidebar figures, for the whole municipality or for the selected sector. */
    describe() {
      const inside = sectors.filter((s) => s.properties.inside).map((s) => s.properties);
      const sector = sectors.find((s) => s.properties.id === this.sectorId)?.properties;
      const area = sector ? [sector] : inside;
      const population = sum(area, (p) => Number(p.population));
      const density = (population / sum(area, (p) => p.area)) * 1e6;
      this.scope = {
        title: sector?.name ?? "Toute la commune",
        facts: `${sector ? `Secteur statistique de ${sector.town}, ` : ""}${number(population)} habitants, ${number(density)} hab./km²`,
      };

      const communePopulation = sum(inside, (p) => Number(p.population));
      this.professions = LIST.map(({ key, source, label }, index) => {
        const column = `two_sfca_score_${key}`;
        const count = sum(area, (p) => Number(p[`doctors_${key}`]));
        const belgium = national[index];
        const own = belgium?.find((r) => r.id === nisCode);
        // Municipal score: population-weighted mean of its sectors.
        const commune = own?.two_sfca_score ?? sum(inside, (p) => p[column] * Number(p.population)) / communePopulation;
        const local = sector ? sector[column] : commune;
        const average = belgium && mean(belgium, (r) => r.two_sfca_score);

        const mine = rows.filter((r) => r.profession === source && (sector ? r.sector === sector.id : r.inside));
        const main = mine.filter((r) => r.address_type === "main");
        const known = main.filter((r) => r.convention_status !== "nan");
        const conventioned = sum(
          known.filter((r) => r.convention_status === "Conventionné"),
          (r) => r.count,
        );
        const secondary = sum(
          mine.filter((r) => r.address_type === "secondary"),
          (r) => r.count,
        );
        // Sectors far outside the commune are not fully covered by the practitioner file.
        const covered = sum(main, (r) => r.count) === count;

        const details = [];
        if (!sector) {
          const local10k = own?.doctors_per_10000 ?? (count / population) * 10000;
          details.push([
            "Pour 10 000 habitants",
            number(local10k, 1) +
              (belgium
                ? ` (Belgique : ${number(
                    mean(belgium, (r) => r.doctors_per_10000),
                    1,
                  )})`
                : ""),
          ]);
        }
        details.push(["Score 2SFCA", number(local, 5)]);
        if (sector) details.push(["Score de la commune", number(commune, 5)]);
        if (belgium) details.push(["Moyenne belge", number(average, 5)]);
        if (covered && known.length)
          details.push(["Entièrement conventionnés", `${conventioned} sur ${sum(known, (r) => r.count)}`]);
        if (covered && secondary) details.push(["En plus, en adresse secondaire", String(secondary)]);

        const comparisons = [];
        if (sector) comparisons.push(compare(local, commune, "la moyenne de la commune"));
        if (average) comparisons.push(compare(local, average, "la moyenne belge"));
        const delta = comparisons.length
          ? `Accessibilité :\n${comparisons.join("\n")}`
          : "Pas de comparaison nationale disponible";
        return { key, label, count, delta, details };
      });
    },

    /** Rebuilds the locations shown on the map and in the list. */
    refresh() {
      const profession = LIST.find((p) => p.key === this.professionKey);
      const mine = rows.filter((r) => r.profession === profession.source);
      const present = STATUSES.filter((s) => mine.some((r) => r.convention_status === s.key));
      this.statusOptions = present.length ? [{ key: "all", label: "Tous" }, ...present] : [];

      const shown = mine.filter((r) => this.statusKey === "all" || r.convention_status === this.statusKey);
      const byPoint = group(shown, (r) => r.lonLat.join());

      allPlaces = [...byPoint]
        .map(([key, items]) => {
          const statuses = [...new Set(items.map((r) => r.convention_status))];
          const status = statuses.length > 1 ? MIXED : (STATUSES.find((s) => s.key === statuses[0]) ?? UNKNOWN);
          const total = sum(items, (r) => r.count);
          const secondary = items.every((r) => r.address_type === "secondary");
          const [lon, lat] = items[0].lonLat;
          return {
            key,
            status,
            total,
            secondary,
            lonLat: items[0].lonLat,
            inside: items[0].inside,
            sector: items[0].sector,
            color: status.color,
            address: items[0].work_address.replaceAll(" | ", ", "),
            meta: `${total} ${total > 1 ? profession.countLabelPlural : profession.countLabel}, ${status.name.toLowerCase()}${secondary ? ", adresse secondaire" : ""}`,
            osm: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`,
          };
        })
        .sort((a, b) => a.address.localeCompare(b.address, "fr"));

      this.places = allPlaces;
      this.legendStatuses = [...new Set(allPlaces.map((p) => p.status))];
      this.selectedKey = null;
      map.select(null);
      map.setPlaces(allPlaces);
    },

    get selected() {
      return this.places.find((p) => p.key === this.selectedKey);
    },

    /** Locations of the current scope: the selected sector, or the whole map. */
    get listed() {
      return this.sectorId ? this.places.filter((p) => p.sector === this.sectorId) : this.places;
    },

    get found() {
      const query = this.query.trim().toLowerCase();
      return this.listed.filter((p) => p.address.toLowerCase().includes(query));
    },

    /** Colors the statistical sectors by population density or accessibility. */
    paint() {
      const access = this.fillKey === "access";
      const column = access ? `two_sfca_score_${this.professionKey}` : "density";
      const format = (v) => number(v, access ? 5 : 0);
      const values = sectors.map((s) => s.properties[column]);
      const domain = [access ? Math.min(...values) : 0, Math.max(...values)];
      const color = scaleSequential((t) => interpolateYlGnBu(0.05 + 0.6 * t)).domain(domain);

      this.legend = {
        title: access ? "Score 2SFCA par secteur" : "Habitants par km²",
        gradient: gradientCss({ domain, color }),
        min: format(domain[0]),
        max: format(domain[1]),
      };
      map.setFill(
        (s) => color(s.properties[column]),
        ({ properties: p }) =>
          `${p.name} (${p.town})\n${number(Number(p.population))} habitants\n${this.legend.title} : ${format(p[column])}`,
      );
    },

    selectSector(id) {
      this.sectorId = id === this.sectorId ? null : id;
      this.select(null);
      this.describe();
      map.selectSector(this.sectorId);
      this.$refs.side.scrollTop = 0;
    },

    select(key, center = false) {
      this.selectedKey = key;
      map.select(
        allPlaces.find((p) => p.key === key),
        center,
      );
    },

    zoom: (factor) => map.zoomBy(factor),
    resetZoom: () => map.reset(),
  };
}

Alpine.data("municipality", createView);
Alpine.start();
