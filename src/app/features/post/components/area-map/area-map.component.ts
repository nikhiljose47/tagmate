import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { MAP_PERF_OPTIONS } from '../../../../core/map/map-defaults';
import { MapStyleService } from '../../../../core/map/map-style.service';
import { LoggerService } from '../../../../core/services/logger.service';
import {
  AREA_COLOR,
  AreaCircle,
  areaBounds,
  areaFeature,
  formatDiameter,
} from '../../../../shared/utils/area.util';

const SOURCE = 'post-area';

/** Still preview of a post's area; tapping it opens the full map. Load it with `@defer`. */
@Component({
  selector: 'app-area-map',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="am-map" #mapEl></div>
    <button type="button" class="am-open" (click)="opened.emit()" aria-label="Open area on map">
      <span><i class="bi bi-circle" aria-hidden="true"></i> Area · {{ size() }} across</span>
    </button>
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      height: 200px;
      margin-top: 12px;
      border: 1px solid var(--tm-border);
      border-radius: 12px;
      overflow: hidden;
      background: var(--tm-bg);
    }
    .am-map {
      position: absolute;
      inset: 0;
    }
    .am-open {
      position: absolute;
      inset: 0;
      z-index: 1;
      display: flex;
      align-items: flex-start;
      padding: 10px;
      border: 0;
      background: none;
      cursor: pointer;
    }
    .am-open span {
      padding: 5px 10px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.78);
      color: #fff;
      font-size: 12px;
      font-weight: 600;
    }
  `,
})
export class AreaMapComponent implements AfterViewInit, OnDestroy {
  readonly area = input.required<AreaCircle>();
  readonly opened = output<void>();
  protected readonly size = computed(() => formatDiameter(this.area().radiusM));

  private readonly mapEl = viewChild.required<ElementRef<HTMLDivElement>>('mapEl');
  private readonly mapStyle = inject(MapStyleService);
  private readonly logger = inject(LoggerService);
  private map?: MapLibreMap;
  private destroyed = false;

  constructor() {
    effect(() => {
      const area = this.area();
      const source = this.map?.getSource(SOURCE) as GeoJSONSource | undefined;
      if (!source) return;
      source.setData(areaFeature(area));
      this.map?.fitBounds(areaBounds(area), { padding: 30, duration: 0 });
    });
  }

  async ngAfterViewInit(): Promise<void> {
    try {
      const [module, style] = await Promise.all([
        import('maplibre-gl'),
        this.mapStyle.getLibertyStyle(),
      ]);
      if (this.destroyed) return;
      const maplibre = (module.default ?? module) as typeof import('maplibre-gl');
      const map = new maplibre.Map({
        container: this.mapEl().nativeElement,
        style,
        bounds: areaBounds(this.area()),
        fitBoundsOptions: { padding: 30 },
        interactive: false,
        attributionControl: { compact: true },
        ...MAP_PERF_OPTIONS,
      });
      this.map = map;
      map.on('style.load', () => {
        map.addSource(SOURCE, { type: 'geojson', data: areaFeature(this.area()) });
        map.addLayer({
          id: `${SOURCE}-fill`,
          type: 'fill',
          source: SOURCE,
          paint: { 'fill-color': AREA_COLOR, 'fill-opacity': 0.18 },
        });
        map.addLayer({
          id: `${SOURCE}-line`,
          type: 'line',
          source: SOURCE,
          paint: { 'line-color': AREA_COLOR, 'line-width': 2.5 },
        });
      });
    } catch (err) {
      // The label and the link to the full map still work.
      this.logger.error('Could not load the area map', err);
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.map?.remove();
  }
}
