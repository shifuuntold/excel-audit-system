// The product-line logic lives in supabase/functions/_shared so the browser and
// the AI Edge Function compute exactly the same figures. This file only adds
// the UI icons.
import {
    Droplets, CupSoda, GlassWater, Citrus, Clapperboard, Candy,
    Droplet, Milk, Coffee, Zap, BatteryCharging, Footprints, Package, Box,
} from "lucide-react";
import * as core from "../../supabase/functions/_shared/productSummary.js";

const ICONS = {
    dtt: Droplets, rtd: CupSoda, champ: GlassWater, gofrut: Citrus, wb: Clapperboard, jp: Candy,
    water: Droplet, dc: Milk, cocoa: Coffee, gluc: Zap, energy: BatteryCharging, reload: Footprints, ff: Package,
};
const withIcon = (g) => ({ ...g, icon: ICONS[g.key] || Box });

export const buildProductSummary = (products) => core.buildProductSummary(products).map(withIcon);
export const ALL_PRODUCT_GROUPS = core.ALL_PRODUCT_GROUPS.map(withIcon);
export const findMatchingGroups = (query) => core.findMatchingGroups(query).map(withIcon);
export const { totalProductsRecorded, auditHasProductGroup } = core;
