import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RectAreaLightHelper } from 'three/addons/helpers/RectAreaLightHelper.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// Variables globales
let scene, camera, renderer, controls;
let paintings = []; // Tableau pour stocker tous les tableaux
let paintingFrames = []; // Tableau pour stocker tous les cadres
let currentPaintingIndex = 0; // Index du tableau actuellement affiché
let mainLight, fillLight, backLight;
let lightHelpers = [];
let spotLights = [];
let spotHelpers = [];
let spotMeshes = []; // Objets 3D visibles représentant les spots au plafond
let ambientLight = null;
let hemisphereLight = null;
let fillLights = []; // Tableau pour stocker toutes les fill lights
let spotOnlyMode = false;
let showHelpers = false; // Afficher les helpers (masqués par défaut)
let currentLightConfigName = 'gallery-spots';
let directionalLight = null;
let areaLight = null;
let animationEnabled = false;
let animationTime = 0;
let artworksData = []; // Données des œuvres à afficher
// Research-backed: museum ~3000K, ACES exposure kept moderate so clearcoat reads
const GALLERY_EXPOSURE = 1.55;
const GALLERY_FOG_DENSITY = 0.0035;
const MUSEUM_ANGLE = 30 * Math.PI / 180; // ERCO / licht.de “museum angle”

// Textures partagées pour optimiser l'utilisation des unités de texture WebGL
let sharedCanvasNormalMap = null;
let sharedCanvasRoughnessMap = null;
let sharedClearcoatNormalMap = null; // varnish film only (not weave)
let sharedEnvironmentMap = null;

// Matériaux partagés pour les spots (pour réduire les uniformes WebGL)
let sharedSpotMaterials = null;
// Matériau partagé pour le dos des tableaux
let sharedBackMaterial = null;

// Configurations d'éclairage (réutilisées depuis gallery3d.js)
const lightConfigurations = {
    'gallery-spots': {
        name: 'Galerie spots',
        spots: {
            enabled: true,
            count: 3,
            // ~3000K gallery LED (museum CCT guidance)
            colorTemperature: 0xffe4c4,
            defaultIntensity: 1.15,
            spacing: 0.8,
            distanceFromWall: 1.15,
            angle: MUSEUM_ANGLE,
            // Cone half-angle: wide enough to cover the canvas, soft edge
            beamAngle: 28 * Math.PI / 180,
            distance: 16,
            penumbra: 0.55,
            decay: 1.35
        },
        ambientLight: {
            enabled: true,
            color: 0xfff4e8,
            intensity: 0.28
        },
        hemisphereLight: {
            enabled: true,
            skyColor: 0xf7f5f0,
            groundColor: 0x8b7355,
            intensity: 0.48
        },
        fillLight: {
            enabled: true,
            type: 'point',
            color: 0xfff0dd,
            intensity: 0.4,
            position: { x: 0, y: 5, z: 0 }
        },
        directionalLight: {
            enabled: false
        },
        areaLight: {
            enabled: false
        }
    },
    'show': {
        name: 'Spectacle animé',
        spots: {
            enabled: true,
            count: 3,
            colorTemperature: 0xfff1de,
            defaultIntensity: 0.7,
            spacing: 0.8,
            distanceFromWall: 1.15,
            angle: 30 * Math.PI / 180,
            beamAngle: 28 * Math.PI / 180,
            distance: 18,
            penumbra: 0.4,
            decay: 1.2,
            animated: true
        },
        ambientLight: {
            enabled: true,
            color: 0xfff8f0,
            intensity: 0.25
        },
        hemisphereLight: {
            enabled: true,
            skyColor: 0xf7f5f0,
            groundColor: 0x6b5344,
            intensity: 0.35
        },
        fillLight: {
            enabled: true,
            type: 'point',
            color: 0xfff4e8,
            intensity: 0.45,
            position: { x: 0, y: 4.5, z: -6.5 }
        },
        directionalLight: {
            enabled: false
        },
        areaLight: {
            enabled: false
        }
    },
    'caterpillar': {
        name: 'Animation chenille',
        spots: {
            enabled: true,
            count: 3,
            colorTemperature: 0xfff1de,
            defaultIntensity: 1.2,
            spacing: 0.8,
            distanceFromWall: 1.15,
            angle: 30 * Math.PI / 180,
            beamAngle: 30 * Math.PI / 180,
            distance: 18,
            penumbra: 0.4,
            decay: 1.2,
            animated: true,
            animationType: 'caterpillar'
        },
        ambientLight: {
            enabled: true,
            color: 0xfff8f0,
            intensity: 0.3
        },
        hemisphereLight: {
            enabled: true,
            skyColor: 0xf7f5f0,
            groundColor: 0x8b7355,
            intensity: 0.45
        },
        fillLight: {
            enabled: true,
            type: 'point',
            color: 0xfff4e8,
            intensity: 0.4,
            position: { x: 0, y: 5, z: 0 }
        },
        directionalLight: {
            enabled: false
        },
        areaLight: {
            enabled: false
        }
    }
};

/**
 * Parse an ids payload: JSON array, or comma-separated ids.
 * Accepts values already decoded by URLSearchParams / URLSearchParams(hash).
 */
function parseIdsPayload(raw) {
    if (!raw) return [];
    const value = raw.trim();
    if (!value) return [];
    if (value.startsWith('[')) {
        try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch (e) {
            console.error('Erreur lors du parsing JSON des IDs:', e);
            return [];
        }
    }
    return value.split(',').map(id => id.trim()).filter(Boolean);
}

/**
 * Read gallery selection from the URL.
 * Prefer the hash (#ids=... / #all=1) so CloudFront/WAF never sees a long
 * query string (Amplify returns 403 "Request blocked" for those).
 * Query-string ?ids= remains supported for short / legacy links.
 */
function getArtworkSelection() {
    const hash = window.location.hash.startsWith('#')
        ? window.location.hash.slice(1)
        : window.location.hash;
    const hashParams = new URLSearchParams(hash);
    const queryParams = new URLSearchParams(window.location.search);

    if (hashParams.get('all') === '1' || queryParams.get('all') === '1') {
        return { mode: 'all', ids: [] };
    }

    const fromHash = hashParams.get('ids');
    if (fromHash) {
        return { mode: 'ids', ids: parseIdsPayload(fromHash) };
    }

    const fromQuery = queryParams.get('ids');
    if (fromQuery) {
        return { mode: 'ids', ids: parseIdsPayload(fromQuery) };
    }

    return { mode: 'none', ids: [] };
}

function getArtworkIds() {
    const selection = getArtworkSelection();
    return selection.mode === 'ids' ? selection.ids : [];
}

// Fonction pour charger les données des œuvres depuis le JSON
async function loadArtworksData() {
    try {
        // Le JSON est dans site/data/artworks.json, depuis gallery3d-multi.html dans site/
        const response = await fetch('data/artworks.json');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        
        // Flatten les données de tous les musées
        const allArtworks = [];
        for (const museum in data) {
            for (const artwork of data[museum]) {
                allArtworks.push(artwork);
            }
        }
        
        return allArtworks;
    } catch (error) {
        console.error('Erreur lors du chargement des données:', error);
        return [];
    }
}

// Fonction pour récupérer les œuvres filtrées par IDs (ou toute la collection)
async function getFilteredArtworks() {
    const selection = getArtworkSelection();
    if (selection.mode === 'none') {
        return [];
    }

    const allArtworks = await loadArtworksData();
    const selected = selection.mode === 'all'
        ? allArtworks
        : allArtworks.filter(artwork => selection.ids.includes(artwork.id));

    // Mapper les données (chemin image relatif depuis site/)
    return selected.map(artwork => ({
        id: artwork.id,
        image: artwork.image_hd_local,
        title: artwork.titre,
        artist: artwork.artiste,
        height: artwork.dimensions?.hauteur || null,
        width: artwork.dimensions?.largeur || null
    }));
}

// Fonction pour créer un objet visuel représentant un spot au plafond
// Échelle réaliste : un spot de galerie fait environ 10-15 cm de diamètre
// lookAtTarget: oriente le faisceau vers l’œuvre (évite les “pastilles” à plat sur le mur)
function createSpotMesh(position, color, lookAtTarget = null) {
    // Initialiser les matériaux partagés une seule fois pour tous les spots
    if (!sharedSpotMaterials) {
        sharedSpotMaterials = {
            base: new THREE.MeshStandardMaterial({
                color: 0x1a1a1a,
                roughness: 0.8,
                metalness: 0.1
            }),
            body: new THREE.MeshStandardMaterial({
                color: 0x2a2a2a,
                roughness: 0.2,
                metalness: 0.8
            }),
            reflector: new THREE.MeshStandardMaterial({
                color: 0xffffff,
                roughness: 0.1,
                metalness: 0.9
                // Pas d'envMapIntensity pour économiser les uniformes
            }),
            ring: new THREE.MeshStandardMaterial({
                color: 0x3a3a3a,
                roughness: 0.3,
                metalness: 0.6
            }),
            center: new THREE.MeshStandardMaterial({
                color: 0xffffff,
                side: THREE.DoubleSide,
                emissive: 0xffffff,
                emissiveIntensity: 2.0
            }),
            screw: new THREE.MeshStandardMaterial({
                color: 0x4a4a4a,
                roughness: 0.4,
                metalness: 0.7
            })
        };
    }
    
    const spotGroup = new THREE.Group();
    
    // Échelle réduite : facteur de 0.5 pour des dimensions réalistes
    const scale = 0.5;
    
    // 1. Base de fixation au plafond (disque plat) - ~12 cm de diamètre
    const baseGeometry = new THREE.CylinderGeometry(0.06 * scale, 0.06 * scale, 0.01 * scale, 32);
    const base = new THREE.Mesh(baseGeometry, sharedSpotMaterials.base);
    base.position.y = 0.005 * scale;
    spotGroup.add(base);
    
    // 2. Corps principal du spot (cylindre qui sort du plafond) - ~10-12 cm de diamètre, ~9 cm de hauteur
    const bodyGeometry = new THREE.CylinderGeometry(0.05 * scale, 0.06 * scale, 0.09 * scale, 32);
    const body = new THREE.Mesh(bodyGeometry, sharedSpotMaterials.body);
    body.position.y = -0.04 * scale;
    spotGroup.add(body);
    
    // 3. Réflecteur/parabole (forme conique évasée) - ~7 cm de diamètre, ~6 cm de hauteur
    const reflectorGeometry = new THREE.ConeGeometry(0.07 * scale, 0.06 * scale, 32, 1, true);
    const reflector = new THREE.Mesh(reflectorGeometry, sharedSpotMaterials.reflector);
    reflector.rotation.x = Math.PI;
    reflector.position.y = -0.10 * scale;
    spotGroup.add(reflector);
    
    // 4. Anneau de finition entre le corps et le réflecteur
    const ringGeometry = new THREE.TorusGeometry(0.06 * scale, 0.005 * scale, 16, 32);
    const ring = new THREE.Mesh(ringGeometry, sharedSpotMaterials.ring);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -0.10 * scale;
    spotGroup.add(ring);
    
    // 5. Source lumineuse principale (disque émissif au centre) - ~4 cm de diamètre
    // Matériau unique par spot pour la couleur (mais partagé pour les autres propriétés)
    const lightGeometry = new THREE.CircleGeometry(0.04 * scale, 32);
    const lightMaterial = new THREE.MeshStandardMaterial({
        color: color,
        side: THREE.DoubleSide,
        emissive: color,
        emissiveIntensity: 1.2
    });
    const lightDisk = new THREE.Mesh(lightGeometry, lightMaterial);
    lightDisk.rotation.x = -Math.PI / 2;
    lightDisk.position.y = -0.13 * scale;
    spotGroup.add(lightDisk);
    
    // 6. Halo lumineux intense autour de la source
    const haloGeometry = new THREE.RingGeometry(0.04 * scale, 0.06 * scale, 32);
    const haloMaterial = new THREE.MeshStandardMaterial({
        color: color,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.5,
        emissive: color,
        emissiveIntensity: 0.8
    });
    const halo = new THREE.Mesh(haloGeometry, haloMaterial);
    halo.rotation.x = -Math.PI / 2;
    halo.position.y = -0.13 * scale;
    spotGroup.add(halo);
    
    // 7. Halo externe plus large et plus subtil
    const outerHaloGeometry = new THREE.RingGeometry(0.06 * scale, 0.09 * scale, 32);
    const outerHaloMaterial = new THREE.MeshStandardMaterial({
        color: color,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.2,
        emissive: color,
        emissiveIntensity: 0.4
    });
    const outerHalo = new THREE.Mesh(outerHaloGeometry, outerHaloMaterial);
    outerHalo.rotation.x = -Math.PI / 2;
    outerHalo.position.y = -0.13 * scale;
    spotGroup.add(outerHalo);
    
    // 8. Point lumineux central intense (pour effet de brillance) - ~1.5 cm de diamètre
    const centerGeometry = new THREE.CircleGeometry(0.015 * scale, 16);
    const center = new THREE.Mesh(centerGeometry, sharedSpotMaterials.center);
    center.rotation.x = -Math.PI / 2;
    center.position.y = -0.13 * scale;
    spotGroup.add(center);
    
    // 9. Vis de fixation (petits détails) - ~0.5 cm de diamètre
    for (let i = 0; i < 4; i++) {
        const screwGeometry = new THREE.CylinderGeometry(0.005 * scale, 0.005 * scale, 0.01 * scale, 8);
        const screw = new THREE.Mesh(screwGeometry, sharedSpotMaterials.screw);
        const angle = (i / 4) * Math.PI * 2;
        screw.position.x = Math.cos(angle) * 0.055 * scale;
        screw.position.z = Math.sin(angle) * 0.055 * scale;
        screw.position.y = 0.01 * scale;
        spotGroup.add(screw);
    }
    
    // Positionner le groupe au plafond et l’orienter vers la toile
    spotGroup.position.copy(position);
    if (lookAtTarget) {
        // L’axe local -Y du mesh pointe vers le bas du réflecteur
        const down = new THREE.Vector3(0, -1, 0);
        const dir = lookAtTarget.clone().sub(position).normalize();
        spotGroup.quaternion.setFromUnitVectors(down, dir);
    }

    return spotGroup;
}

// Fonction pour créer un helper de lumière
function createLightHelper(light) {
    const helperGroup = new THREE.Group();
    
    if (light.type === 'SpotLight') {
        const coneLength = light.distance || 5;
        const coneGeometry = new THREE.ConeGeometry(
            Math.tan(light.angle) * coneLength,
            coneLength,
            16,
            1,
            true
        );
        const coneMaterial = new THREE.MeshBasicMaterial({
            color: light.color,
            opacity: 0.2,
            transparent: true,
            wireframe: true,
            side: THREE.DoubleSide
        });
        const cone = new THREE.Mesh(coneGeometry, coneMaterial);
        cone.rotation.x = Math.PI;
        helperGroup.add(cone);
        
        const sphereGeometry = new THREE.SphereGeometry(0.15, 16, 16);
        const sphereMaterial = new THREE.MeshBasicMaterial({
            color: light.color,
            opacity: 0.6,
            transparent: true
        });
        const sphere = new THREE.Mesh(sphereGeometry, sphereMaterial);
        helperGroup.add(sphere);
    } else if (light.type === 'RectAreaLight') {
        const helper = new RectAreaLightHelper(light);
        helperGroup.add(helper);
    }
    
    return helperGroup;
}

// Texture parquet chêne (lattes longitudinales + grain) — plus musée que le damier
function createParquetTexture() {
    const size = 1024;
    const plankH = 56;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');

    const tones = ['#c4a574', '#b8955f', '#d0b082', '#a8844e', '#c9aa70', '#b69058'];

    for (let y = 0; y < size; y += plankH) {
        let x = 0;
        const rowOffset = ((y / plankH) % 2) * 90;
        x = -rowOffset;
        while (x < size) {
            const plankW = 160 + Math.floor(Math.random() * 120);
            const tone = tones[Math.floor(Math.random() * tones.length)];
            context.fillStyle = tone;
            context.fillRect(x, y, plankW - 1, plankH - 1);

            // Grain du bois
            context.strokeStyle = 'rgba(90, 60, 30, 0.08)';
            context.lineWidth = 1;
            for (let g = 0; g < 7; g++) {
                const gy = y + 6 + g * ((plankH - 12) / 7) + (Math.random() - 0.5) * 2;
                context.beginPath();
                context.moveTo(x + 2, gy);
                for (let px = x + 2; px < x + plankW - 2; px += 8) {
                    context.lineTo(px, gy + (Math.random() - 0.5) * 1.5);
                }
                context.stroke();
            }

            // Joints
            context.strokeStyle = 'rgba(70, 45, 20, 0.35)';
            context.strokeRect(x + 0.5, y + 0.5, plankW - 1, plankH - 1);
            x += plankW;
        }
    }

    const imageData = context.getImageData(0, 0, size, size);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
        const noise = (Math.random() - 0.5) * 8;
        data[i] = Math.max(0, Math.min(255, data[i] + noise));
        data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + noise * 0.85));
        data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + noise * 0.6));
    }
    context.putImageData(imageData, 0, 0);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 8;
    texture.repeat.set(8, 7);
    texture.needsUpdate = true;
    return texture;
}

function createParquetRoughnessMap() {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#b0b0b0';
    ctx.fillRect(0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    for (let i = 0; i < img.data.length; i += 4) {
        const v = 150 + Math.floor((Math.random() - 0.5) * 40);
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(8, 7);
    texture.needsUpdate = true;
    return texture;
}

// Fonction pour créer le sol de la galerie
function createGalleryFloor() {
    const floorGeometry = new THREE.PlaneGeometry(60, 50);
    const floorTexture = createParquetTexture();
    const roughnessMap = createParquetRoughnessMap();

    const floorMaterial = new THREE.MeshStandardMaterial({
        map: floorTexture,
        roughnessMap,
        color: 0xffffff,
        roughness: 0.42,
        metalness: 0.0,
        flatShading: false
    });

    const floor = new THREE.Mesh(floorGeometry, floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -2;
    floor.receiveShadow = true;
    return floor;
}

// Plinthes + cimaise pour ancrer la salle (détail musée)
function createGalleryTrim() {
    const group = new THREE.Group();
    const roomWidth = 60;
    const roomDepth = 50;
    const floorY = -2;
    const wallHeight = 8;
    const skirtingH = 0.14;
    const railH = 0.04;
    const railY = floorY + wallHeight - 0.55;
    const wood = new THREE.MeshStandardMaterial({
        color: 0x6e4f32,
        roughness: 0.55,
        metalness: 0.05
    });
    const paint = new THREE.MeshStandardMaterial({
        color: 0xeee8dc,
        roughness: 0.7,
        metalness: 0.0
    });

    const addBox = (w, h, d, x, y, z, rotY, material) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
        mesh.position.set(x, y, z);
        mesh.rotation.y = rotY || 0;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
    };

    // Plinthes (4 murs)
    addBox(roomWidth, skirtingH, 0.06, 0, floorY + skirtingH / 2, -roomDepth / 2 + 0.03, 0, wood);
    addBox(roomWidth, skirtingH, 0.06, 0, floorY + skirtingH / 2, roomDepth / 2 - 0.03, 0, wood);
    addBox(roomDepth, skirtingH, 0.06, -roomWidth / 2 + 0.03, floorY + skirtingH / 2, 0, Math.PI / 2, wood);
    addBox(roomDepth, skirtingH, 0.06, roomWidth / 2 - 0.03, floorY + skirtingH / 2, 0, Math.PI / 2, wood);

    // Cimaise / picture rail
    addBox(roomWidth, railH, 0.045, 0, railY, -roomDepth / 2 + 0.025, 0, paint);
    addBox(roomWidth, railH, 0.045, 0, railY, roomDepth / 2 - 0.025, 0, paint);
    addBox(roomDepth, railH, 0.045, -roomWidth / 2 + 0.025, railY, 0, Math.PI / 2, paint);
    addBox(roomDepth, railH, 0.045, roomWidth / 2 - 0.025, railY, 0, Math.PI / 2, paint);

    return group;
}

// Fonction pour créer une texture de mur avec relief et nuances
// Fonction pour créer une texture de mur typique de musée (blanc cassé/ivoire avec texture de plâtre)
function createWallTexture() {
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    
    // Couleur de base : blanc cassé/ivoire typique des musées (#F7F5F0)
    // Cette couleur est plus chaude que le blanc pur, caractéristique des murs de musée
    const baseColor = { r: 247, g: 245, b: 240 }; // #F7F5F0 - blanc musée classique
    
    // Remplir avec la couleur de base
    context.fillStyle = `rgb(${baseColor.r}, ${baseColor.g}, ${baseColor.b})`;
    context.fillRect(0, 0, size, size);
    
    // Ajouter des variations subtiles de couleur pour simuler le plâtre
    const imageData = context.getImageData(0, 0, size, size);
    const data = imageData.data;
    
    // Créer un bruit de Perlin simplifié pour des variations naturelles de plâtre
    for (let i = 0; i < data.length; i += 4) {
        const x = (i / 4) % size;
        const y = Math.floor((i / 4) / size);
        
        // Variations subtiles avec plusieurs fréquences pour un effet de plâtre réaliste
        const noise1 = Math.sin(x * 0.015) * Math.cos(y * 0.015) * 3;
        const noise2 = Math.sin(x * 0.05) * Math.cos(y * 0.05) * 1.5;
        const noise3 = (Math.random() - 0.5) * 8; // Grain aléatoire subtil
        
        const noise = noise1 + noise2 + noise3;
        
        // Appliquer les variations tout en restant dans la gamme blanc cassé
        const r = Math.max(240, Math.min(252, baseColor.r + noise));
        const g = Math.max(240, Math.min(252, baseColor.g + noise * 0.8));
        const b = Math.max(235, Math.min(248, baseColor.b + noise * 0.6));
        
        data[i] = r;     // R
        data[i + 1] = g; // G
        data[i + 2] = b; // B
        data[i + 3] = 255; // A
    }
    
    context.putImageData(imageData, 0, 0);
    
    // Ajouter des imperfections subtiles de plâtre (petites variations de relief)
    context.globalAlpha = 0.06;
    for (let i = 0; i < 150; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const radius = 20 + Math.random() * 40;
        
        const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
        gradient.addColorStop(0, 'rgba(0, 0, 0, 0.12)');
        gradient.addColorStop(0.4, 'rgba(0, 0, 0, 0.04)');
        gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
        
        context.fillStyle = gradient;
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fill();
    }
    
    // Ajouter des lignes très subtiles pour simuler les joints de plâtre (verticales et horizontales)
    context.globalAlpha = 0.03;
    context.strokeStyle = 'rgba(0, 0, 0, 0.15)';
    context.lineWidth = 0.5;
    
    // Lignes horizontales (joints de plâtre horizontaux)
    for (let y = 0; y < size; y += 180) {
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(size, y);
        context.stroke();
    }
    
    // Lignes verticales (joints de plâtre verticaux)
    for (let x = 0; x < size; x += 180) {
        context.beginPath();
        context.moveTo(x, 0);
        context.lineTo(x, size);
        context.stroke();
    }
    
    // Ajouter un léger grain de texture (simulation de la texture de plâtre)
    context.globalAlpha = 0.04;
    for (let i = 0; i < 3000; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const brightness = Math.random() * 0.3 - 0.15; // Variations très subtiles
        
        context.fillStyle = `rgba(${Math.floor(128 + brightness * 127)}, ${Math.floor(128 + brightness * 127)}, ${Math.floor(128 + brightness * 127)}, 0.3)`;
        context.fillRect(x, y, 1, 1);
    }
    
    context.globalAlpha = 1.0;
    
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(3, 3); // Répéter la texture sur les murs
    texture.generateMipmaps = false; // Désactiver les mipmaps pour éviter l'avertissement WebGL
    texture.minFilter = THREE.LinearFilter; // Utiliser LinearFilter au lieu de LinearMipmapLinearFilter
    texture.needsUpdate = true;
    
    return texture;
}

// Fonction pour créer une normal map pour le relief des murs
function createWallNormalMap() {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    
    // Base pour normal map (RGB = 128, 128, 255 = surface plate)
    context.fillStyle = 'rgb(128, 128, 255)';
    context.fillRect(0, 0, size, size);
    
    const imageData = context.getImageData(0, 0, size, size);
    const data = imageData.data;
    
    for (let i = 0; i < data.length; i += 4) {
        const x = (i / 4) % size;
        const y = Math.floor((i / 4) / size);
        
        // Créer des variations plus prononcées pour le relief
        const noise1 = Math.sin(x * 0.05) * Math.cos(y * 0.05) * 8;
        const noise2 = (Math.random() - 0.5) * 15;
        const noise = noise1 + noise2;
        
        const baseR = 128;
        const baseG = 128;
        const baseB = 255;
        
        data[i] = Math.max(115, Math.min(140, baseR + noise));     // R
        data[i + 1] = Math.max(115, Math.min(140, baseG + noise)); // G
        data[i + 2] = Math.max(245, Math.min(255, baseB));         // B
        data[i + 3] = 255;                                          // A
    }
    
    context.putImageData(imageData, 0, 0);
    
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(3, 3);
    texture.needsUpdate = true;
    
    return texture;
}

// Fonction pour créer une roughness map pour les murs
function createWallRoughnessMap() {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    
    // Base de rugosité moyenne
    const baseRoughness = 140;
    context.fillStyle = `rgb(${baseRoughness}, ${baseRoughness}, ${baseRoughness})`;
    context.fillRect(0, 0, size, size);
    
    const imageData = context.getImageData(0, 0, size, size);
    const data = imageData.data;
    
    for (let i = 0; i < data.length; i += 4) {
        const roughnessVariation = (Math.random() - 0.5) * 20;
        const roughness = Math.max(130, Math.min(150, baseRoughness + roughnessVariation));
        
        data[i] = roughness;
        data[i + 1] = roughness;
        data[i + 2] = roughness;
        data[i + 3] = 255;
    }
    
    context.putImageData(imageData, 0, 0);
    
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2, 2);
    texture.needsUpdate = true;
    
    return texture;
}

// Fonction pour créer les murs de la galerie
function createGalleryWalls() {
    const wallGroup = new THREE.Group();
    
    // Créer la texture pour les murs (simplifié pour réduire les uniformes)
    const wallTexture = createWallTexture();
    // Pas de normalMap ni roughnessMap pour économiser les uniformes WebGL
    
    // Matériau simplifié pour réduire les uniformes WebGL (seulement map, pas de normalMap)
    // Couleur blanc cassé/ivoire typique des musées (#F7F5F0)
    const wallMaterial = new THREE.MeshStandardMaterial({
        map: wallTexture,
        color: 0xf7f5f0, // Blanc cassé/ivoire typique des murs de musée (plus chaud que le blanc pur)
        roughness: 0.88,
        metalness: 0.0,
        flatShading: false,
        envMapIntensity: 0
    });
    
    const wallHeight = 8;
    const roomWidth = 60; // Largeur de la salle (encore agrandie)
    const roomDepth = 50; // Profondeur de la salle (encore agrandie)
    
    // Mur arrière
    const backWall = new THREE.Mesh(
        new THREE.PlaneGeometry(roomWidth, wallHeight),
        wallMaterial
    );
    backWall.position.set(0, wallHeight / 2 - 2, -roomDepth / 2);
    backWall.receiveShadow = true;
    backWall.castShadow = false;
    wallGroup.add(backWall);
    
    // Mur gauche
    const leftWall = new THREE.Mesh(
        new THREE.PlaneGeometry(roomDepth, wallHeight),
        wallMaterial
    );
    leftWall.position.set(-roomWidth / 2, wallHeight / 2 - 2, 0);
    leftWall.rotation.y = Math.PI / 2;
    leftWall.receiveShadow = true;
    leftWall.castShadow = false;
    wallGroup.add(leftWall);
    
    // Mur droit
    const rightWall = new THREE.Mesh(
        new THREE.PlaneGeometry(roomDepth, wallHeight),
        wallMaterial
    );
    rightWall.position.set(roomWidth / 2, wallHeight / 2 - 2, 0);
    rightWall.rotation.y = -Math.PI / 2;
    rightWall.receiveShadow = true;
    rightWall.castShadow = false;
    wallGroup.add(rightWall);
    
    // Mur avant
    const frontWall = new THREE.Mesh(
        new THREE.PlaneGeometry(roomWidth, wallHeight),
        wallMaterial
    );
    frontWall.position.set(0, wallHeight / 2 - 2, roomDepth / 2);
    frontWall.rotation.y = Math.PI; // Face vers l'intérieur de la salle
    frontWall.receiveShadow = true;
    frontWall.castShadow = false;
    wallGroup.add(frontWall);
    
    return wallGroup;
}

// Fonction pour créer le plafond de la galerie
function createGalleryCeiling() {
    const roomWidth = 60;
    const roomDepth = 50;
    const ceilingHeight = 3; // Hauteur du plafond à 3m
    
    // Matériau simplifié sans textures pour réduire les uniformes WebGL
    const ceilingMaterial = new THREE.MeshStandardMaterial({
        color: 0xffffff, // Blanc pur
        roughness: 0.9,
        metalness: 0.0,
        flatShading: false
        // Pas de textures pour économiser les uniformes
    });
    
    const ceiling = new THREE.Mesh(
        new THREE.PlaneGeometry(roomWidth, roomDepth),
        ceilingMaterial
    );
    ceiling.rotation.x = Math.PI / 2; // Rotation pour être horizontal
    ceiling.position.y = ceilingHeight; // Position à 3m de hauteur (sol à y=-2)
    ceiling.receiveShadow = true;
    ceiling.castShadow = false; // Le plafond ne projette pas d'ombres
    
    return ceiling;
}

// Fonction pour créer une texture d'environnement
function createEnvironmentMap() {
    // Créer une texture d'environnement équirectangulaire haute résolution
    // qui simule fidèlement l'environnement de la galerie (murs, plafond, sol, lumières)
    const size = 512; // Résolution augmentée pour plus de détails
    const canvas = document.createElement('canvas');
    canvas.width = size * 2; // Format équirectangulaire : 2:1
    canvas.height = size;
    const context = canvas.getContext('2d');
    
    // Couleurs de l'environnement
    const wallColor = '#f5f5f0'; // Murs (blanc cassé musée)
    const ceilingColor = '#fafafa'; // Plafond (plus clair)
    const floorColor = '#c9a961'; // Sol (parquet)
    const lightColor = '#fff8e6'; // Couleur des spots (4000K)
    
    // Remplir avec la couleur de base (murs)
    context.fillStyle = wallColor;
    context.fillRect(0, 0, canvas.width, canvas.height);
    
    // Dessiner le sol (partie inférieure de l'image équirectangulaire)
    const floorStart = size * 0.6; // Le sol commence à 60% de la hauteur
    const floorGradient = context.createLinearGradient(0, floorStart, 0, size);
    floorGradient.addColorStop(0, wallColor);
    floorGradient.addColorStop(0.3, '#d4b873'); // Transition
    floorGradient.addColorStop(1, floorColor);
    context.fillStyle = floorGradient;
    context.fillRect(0, floorStart, canvas.width, size - floorStart);
    
    // Ajouter un motif de parquet subtil dans le reflet du sol
    context.strokeStyle = '#b8954f';
    context.lineWidth = 0.5;
    const tileSize = 20;
    for (let x = 0; x < canvas.width; x += tileSize) {
        context.beginPath();
        context.moveTo(x, floorStart);
        context.lineTo(x, size);
        context.stroke();
    }
    for (let y = floorStart; y < size; y += tileSize) {
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(canvas.width, y);
        context.stroke();
    }
    
    // Dessiner le plafond (partie supérieure)
    const ceilingEnd = size * 0.15; // Le plafond occupe les 15% supérieurs
    const ceilingGradient = context.createLinearGradient(0, 0, 0, ceilingEnd);
    ceilingGradient.addColorStop(0, ceilingColor);
    ceilingGradient.addColorStop(1, wallColor);
    context.fillStyle = ceilingGradient;
    context.fillRect(0, 0, canvas.width, ceilingEnd);
    
    // Ajouter les spots lumineux au plafond (reflets des lumières)
    // Utiliser le nombre réel de spots si disponible, sinon 3 par défaut
    const numSpots = spotLights.length > 0 ? spotLights.length : 3;
    const spotSpacing = canvas.width / (numSpots + 1);
    for (let i = 1; i <= numSpots; i++) {
        const spotX = i * spotSpacing;
        const spotY = ceilingEnd * 0.5;
        
        // Cône de lumière des spots - plus intense et visible
        const lightGradient = context.createRadialGradient(spotX, spotY, 0, spotX, spotY, 120);
        lightGradient.addColorStop(0, '#ffffff'); // Centre blanc pur pour reflets intenses
        lightGradient.addColorStop(0.2, lightColor);
        lightGradient.addColorStop(0.4, '#fff4e6');
        lightGradient.addColorStop(0.7, '#f5f5f0');
        lightGradient.addColorStop(1, 'transparent');
        
        context.fillStyle = lightGradient;
        context.beginPath();
        context.arc(spotX, spotY, 120, 0, Math.PI * 2);
        context.fill();
        
        // Point lumineux central - plus grand et plus visible
        context.fillStyle = '#ffffff';
        context.beginPath();
        context.arc(spotX, spotY, 8, 0, Math.PI * 2);
        context.fill();
        
        // Halo lumineux autour du point central
        const haloGradient = context.createRadialGradient(spotX, spotY, 0, spotX, spotY, 20);
        haloGradient.addColorStop(0, 'rgba(255, 255, 255, 0.8)');
        haloGradient.addColorStop(1, 'transparent');
        context.fillStyle = haloGradient;
        context.beginPath();
        context.arc(spotX, spotY, 20, 0, Math.PI * 2);
        context.fill();
    }
    
    // Ajouter des reflets subtils des murs latéraux
    // Côtés gauche et droit (dans une projection équirectangulaire)
    const sideGradient = context.createLinearGradient(0, 0, canvas.width, 0);
    sideGradient.addColorStop(0, '#e8e8e3'); // Mur gauche (plus sombre)
    sideGradient.addColorStop(0.25, wallColor);
    sideGradient.addColorStop(0.75, wallColor);
    sideGradient.addColorStop(1, '#e8e8e3'); // Mur droit (plus sombre)
    
    context.fillStyle = sideGradient;
    context.globalAlpha = 0.3;
    context.fillRect(0, ceilingEnd, canvas.width, floorStart - ceilingEnd);
    context.globalAlpha = 1.0;
    
    // Ajouter des variations subtiles de lumière (fenêtres, éclairage naturel)
    const windowGradient = context.createLinearGradient(canvas.width * 0.3, 0, canvas.width * 0.7, 0);
    windowGradient.addColorStop(0, 'transparent');
    windowGradient.addColorStop(0.5, 'rgba(255, 255, 255, 0.1)'); // Fenêtre lumineuse
    windowGradient.addColorStop(1, 'transparent');
    
    context.fillStyle = windowGradient;
    context.fillRect(0, ceilingEnd, canvas.width, (floorStart - ceilingEnd) * 0.5);
    
    // Ajouter un peu de grain/texture pour plus de réalisme
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
        const noise = (Math.random() - 0.5) * 3; // Grain très subtil
        data[i] = Math.max(0, Math.min(255, data[i] + noise));     // R
        data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + noise)); // G
        data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + noise)); // B
    }
    context.putImageData(imageData, 0, 0);
    
    // Convertir en texture avec mapping équirectangulaire
    const texture = new THREE.CanvasTexture(canvas);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.needsUpdate = true;
    
    return texture;
}

// Fonction pour créer une normal map de grain de toile
function createCanvasNormalMap() {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    
    const threadSize = 3;
    const threadSpacing = 5;
    
    context.fillStyle = 'rgb(128, 128, 255)';
    context.fillRect(0, 0, size, size);
    
    for (let y = 0; y < size; y += threadSpacing) {
        context.fillStyle = 'rgb(100, 100, 255)';
        context.fillRect(0, y, size, threadSize);
    }
    
    for (let x = 0; x < size; x += threadSpacing) {
        context.fillStyle = 'rgb(100, 100, 255)';
        context.fillRect(x, 0, threadSize, size);
    }
    
    const imageData = context.getImageData(0, 0, size, size);
    const data = imageData.data;
    
    for (let i = 0; i < data.length; i += 4) {
        const noise = (Math.random() - 0.5) * 15;
        data[i] = Math.max(0, Math.min(255, data[i] + noise));
        data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + noise));
        data[i + 2] = Math.max(180, Math.min(255, data[i + 2] + noise * 0.8));
    }
    
    context.putImageData(imageData, 0, 0);
    
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2, 2);
    texture.needsUpdate = true;
    
    return texture;
}

// Fonction pour créer une texture de rugosité
function createCanvasRoughnessMap() {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    
    const baseRoughness = 128;
    context.fillStyle = `rgb(${baseRoughness}, ${baseRoughness}, ${baseRoughness})`;
    context.fillRect(0, 0, size, size);
    
    const imageData = context.getImageData(0, 0, size, size);
    const data = imageData.data;
    
    for (let i = 0; i < data.length; i += 4) {
        const roughnessVariation = (Math.random() - 0.5) * 15;
        const roughness = Math.max(100, Math.min(155, baseRoughness + roughnessVariation));
        
        data[i] = roughness;
        data[i + 1] = roughness;
        data[i + 2] = roughness;
        data[i + 3] = 255;
    }
    
    context.putImageData(imageData, 0, 0);
    
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2, 2);
    texture.needsUpdate = true;
    
    return texture;
}

// Styles de cadres réalistes
const frameStyles = {
    classic_gold: {
        color: 0xd4af37, // Or classique
        roughness: 0.3,
        metalness: 0.8,
        depth: 0.12,
        name: 'Classique doré'
    },
    dark_wood: {
        color: 0x3d2817, // Bois foncé
        roughness: 0.8,
        metalness: 0.0,
        depth: 0.1,
        name: 'Bois foncé'
    },
    light_wood: {
        color: 0xd4a574, // Bois clair
        roughness: 0.7,
        metalness: 0.0,
        depth: 0.1,
        name: 'Bois clair'
    },
    ornate_gold: {
        color: 0xffd700, // Or brillant
        roughness: 0.2,
        metalness: 0.9,
        depth: 0.15,
        name: 'Orné doré'
    },
    black_modern: {
        color: 0x2c241c, // Brun-noir laqué (moins “plastique” que le noir plat)
        roughness: 0.35,
        metalness: 0.25,
        depth: 0.09,
        name: 'Moderne noir'
    },
    mahogany: {
        color: 0x8b4513, // Acajou
        roughness: 0.6,
        metalness: 0.0,
        depth: 0.12,
        name: 'Acajou'
    },
    silver: {
        color: 0xc0c0c0, // Argent
        roughness: 0.3,
        metalness: 0.7,
        depth: 0.1,
        name: 'Argent'
    },
    walnut: {
        color: 0x5c4033, // Noyer
        roughness: 0.7,
        metalness: 0.0,
        depth: 0.11,
        name: 'Noyer'
    }
};

// Fonction pour obtenir un style de cadre aléatoire ou basé sur l'index
function getFrameStyle(index) {
    const styleKeys = Object.keys(frameStyles);
    // Utiliser l'index pour avoir une distribution variée mais déterministe
    return frameStyles[styleKeys[index % styleKeys.length]];
}

// Cadre multi-profils (baguette / gola / passe-partout) pour un relief plus crédible
function createFrame(width, height, style = null) {
    const frameGroup = new THREE.Group();
    
    if (!style) {
        style = frameStyles.dark_wood;
    }
    
    const depth = (style.depth || 0.1) * 1.15;
    const outer = depth;
    const mid = depth * 0.62;
    const inner = depth * 0.34;
    const frameMaterial = new THREE.MeshStandardMaterial({
        color: style.color,
        roughness: style.roughness,
        metalness: style.metalness
    });
    const highlightMaterial = new THREE.MeshStandardMaterial({
        color: new THREE.Color(style.color).offsetHSL(0, 0, 0.08).getHex(),
        roughness: Math.max(0.15, style.roughness - 0.1),
        metalness: Math.min(1, style.metalness + 0.1)
    });
    const shadowMaterial = new THREE.MeshStandardMaterial({
        color: new THREE.Color(style.color).multiplyScalar(0.55).getHex(),
        roughness: Math.min(1, style.roughness + 0.2),
        metalness: style.metalness * 0.5
    });
    const matBorder = Math.max(0.05, Math.min(width, height) * 0.055);
    const matMaterial = new THREE.MeshStandardMaterial({
        color: 0xf6f1e6,
        roughness: 0.9,
        metalness: 0.0
    });
    
    const addRail = (w, h, d, x, y, z, material) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
        mesh.position.set(x, y, z);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        frameGroup.add(mesh);
    };

    const addRectFrame = (inset, thickness, depthZ, z, material) => {
        const iw = width + inset * 2;
        const ih = height + inset * 2;
        addRail(iw + thickness * 2, thickness, depthZ, 0, height / 2 + inset + thickness / 2, z, material);
        addRail(iw + thickness * 2, thickness, depthZ, 0, -height / 2 - inset - thickness / 2, z, material);
        addRail(thickness, ih, depthZ, -width / 2 - inset - thickness / 2, 0, z, material);
        addRail(thickness, ih, depthZ, width / 2 + inset + thickness / 2, 0, z, material);
    };

    // Profils successifs (extérieur → intérieur)
    addRectFrame(outer, outer, depth, 0, frameMaterial);
    addRectFrame(mid * 0.85, mid * 0.45, depth * 0.7, depth * 0.08, highlightMaterial);
    addRectFrame(inner * 0.55, inner * 0.35, depth * 0.45, depth * 0.16, shadowMaterial);

    // Passe-partout
    addRectFrame(0, matBorder, 0.014, depth * 0.32, matMaterial);

    // Filet doré fin autour du passe-partout
    const fillet = new THREE.MeshStandardMaterial({
        color: 0xc9a227,
        roughness: 0.35,
        metalness: 0.75
    });
    addRectFrame(-0.004, 0.006, 0.01, depth * 0.34, fillet);
    
    if (style.name === 'Orné doré') {
        const cornerDetail = new THREE.Mesh(
            new THREE.BoxGeometry(depth * 1.35, depth * 1.35, depth * 0.9),
            highlightMaterial
        );
        [
            { x: -width / 2 - outer, y: height / 2 + outer },
            { x: width / 2 + outer, y: height / 2 + outer },
            { x: -width / 2 - outer, y: -height / 2 - outer },
            { x: width / 2 + outer, y: -height / 2 - outer }
        ].forEach(corner => {
            const cornerMesh = cornerDetail.clone();
            cornerMesh.position.set(corner.x, corner.y, depth * 0.05);
            cornerMesh.castShadow = true;
            frameGroup.add(cornerMesh);
        });
    }
    
    return frameGroup;
}

/** Normal map de tissage de toile (partagée entre toutes les œuvres). */
function ensureSharedCanvasNormalMap() {
    if (sharedCanvasNormalMap) return sharedCanvasNormalMap;

    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(128, 128, 255)';
    ctx.fillRect(0, 0, size, size);

    const spacing = 3;
    const thread = 1.2;
    const depth = 18;
    for (let y = 0; y < size; y += spacing) {
        ctx.fillStyle = `rgb(${128 - depth}, ${128 - depth}, ${255 - depth})`;
        ctx.fillRect(0, y, size, thread);
    }
    for (let x = 0; x < size; x += spacing) {
        ctx.fillStyle = `rgb(${128 - depth}, ${128 - depth}, ${255 - depth})`;
        ctx.fillRect(x, 0, thread, size);
    }

    const img = ctx.getImageData(0, 0, size, size);
    for (let i = 0; i < img.data.length; i += 4) {
        const n = (Math.random() - 0.5) * 10;
        img.data[i] = Math.max(0, Math.min(255, img.data[i] + n));
        img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + n));
        img.data[i + 2] = Math.max(170, Math.min(255, img.data[i + 2] + n * 0.25));
    }
    ctx.putImageData(img, 0, 0);

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(14, 14);
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    sharedCanvasNormalMap = texture;
    return texture;
}

/** Roughness map grain de toile (partagée). */
function ensureSharedCanvasRoughnessMap() {
    if (sharedCanvasRoughnessMap) return sharedCanvasRoughnessMap;

    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(size, size);
    for (let i = 0; i < img.data.length; i += 4) {
        const v = 118 + Math.floor((Math.random() - 0.5) * 28);
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(6, 6);
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    sharedCanvasRoughnessMap = texture;
    return texture;
}

/**
 * Clearcoat normal: soft varnish orange-peel / micro-scratches ONLY.
 * Three.js docs: clearcoat normals are independent of the base weave map
 * (mrdoob#12867 / #17079). Do not reuse the canvas weave here.
 */
function ensureSharedClearcoatNormalMap() {
    if (sharedClearcoatNormalMap) return sharedClearcoatNormalMap;

    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(128, 128, 255)';
    ctx.fillRect(0, 0, size, size);

    // Broad shallow “orange peel”
    for (let i = 0; i < 40; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const r = 18 + Math.random() * 40;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        const d = 6 + Math.random() * 6;
        g.addColorStop(0, `rgba(${128 - d}, ${128 - d}, ${255 - d * 0.3}, 0.55)`);
        g.addColorStop(1, 'rgba(128, 128, 255, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
    }

    // Fine swirl scratches
    ctx.strokeStyle = 'rgba(110, 110, 240, 0.25)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 25; i++) {
        const x0 = Math.random() * size;
        const y0 = Math.random() * size;
        const a = Math.random() * Math.PI * 2;
        const len = 20 + Math.random() * 60;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(
            x0 + Math.cos(a) * len * 0.5 + (Math.random() - 0.5) * 12,
            y0 + Math.sin(a) * len * 0.5 + (Math.random() - 0.5) * 12,
            x0 + Math.cos(a) * len,
            y0 + Math.sin(a) * len
        );
        ctx.stroke();
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2.5, 2.5);
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    sharedClearcoatNormalMap = texture;
    return texture;
}

/** Env map galerie pour reflets de vernis (PMREM, partagée). */
function ensureSharedEnvironmentMap() {
    if (sharedEnvironmentMap || !renderer) return sharedEnvironmentMap;
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    sharedEnvironmentMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    return sharedEnvironmentMap;
}

// Fonction pour charger un tableau
function loadPainting(artwork, position) {
    return new Promise((resolve, reject) => {
        const loader = new THREE.TextureLoader();
        // Les images sont dans images/ à la racine, gallery3d-multi.html est dans site/
        // Donc le chemin doit être ../images/...
        let imagePath = artwork.image;
        
        // Convertir le chemin depuis site/ vers la racine
        if (imagePath.startsWith('images/')) {
            imagePath = `../${imagePath}`;
        } else if (!imagePath.startsWith('../')) {
            imagePath = `../images/${imagePath}`;
        }
        
        console.log('Chargement de l\'image:', imagePath);
        
        loader.load(
            imagePath,
            (texture) => {
                texture.colorSpace = THREE.SRGBColorSpace;
                texture.anisotropy = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() || 4);
                texture.generateMipmaps = true;
                texture.minFilter = THREE.LinearMipmapLinearFilter;
                texture.magFilter = THREE.LinearFilter;
                texture.needsUpdate = true;
                
                let width, height;
                
                if (artwork.height && artwork.width) {
                    height = parseFloat(artwork.height) / 100;
                    width = parseFloat(artwork.width) / 100;
                } else {
                    const maxWidth = 2.5;
                    const maxHeight = 2;
                    const imageAspect = texture.image.height / texture.image.width;
                    
                    if (imageAspect > maxHeight / maxWidth) {
                        height = maxHeight;
                        width = height / imageAspect;
                    } else {
                        width = maxWidth;
                        height = width * imageAspect;
                    }
                }
                
                const geometry = new THREE.PlaneGeometry(width, height, 1, 1);
                const canvasNormalMap = ensureSharedCanvasNormalMap();
                const canvasRoughnessMap = ensureSharedCanvasRoughnessMap();
                const clearcoatNormalMap = ensureSharedClearcoatNormalMap();
                const envMap = ensureSharedEnvironmentMap();

                // Single-layer PBR: pigment + weave (base) + varnish film (clearcoat).
                // Sources: Three.js MeshPhysicalMaterial clearcoat docs; CraftPBR coat layering;
                // ERCO museum angle for lighting (spots). No separate varnish plane — it
                // flattens color and doubles PhysicalMaterial cost ×20 paintings.
                const paintMaterial = new THREE.MeshPhysicalMaterial({
                    map: texture,
                    normalMap: canvasNormalMap,
                    normalScale: new THREE.Vector2(0.22, 0.22),
                    roughnessMap: canvasRoughnessMap,
                    roughness: 0.52,
                    metalness: 0.0,
                    clearcoat: 0.85,
                    clearcoatRoughness: 0.12,
                    clearcoatNormalMap,
                    clearcoatNormalScale: new THREE.Vector2(0.12, 0.12),
                    // Tiny emissive only — high emissiveMap washes out PBR (flattens varnish)
                    emissiveMap: texture,
                    emissive: 0xffffff,
                    emissiveIntensity: 0.06,
                    side: THREE.FrontSide
                });
                if (envMap) {
                    paintMaterial.envMap = envMap;
                    paintMaterial.envMapIntensity = 0.75;
                }

                if (!sharedBackMaterial) {
                    sharedBackMaterial = new THREE.MeshStandardMaterial({
                        color: 0xcbb89a,
                        roughness: 0.85,
                        metalness: 0.0,
                        side: THREE.FrontSide
                    });
                }

                const paintingGroup = new THREE.Group();

                // Châssis / épaisseur de toile (côtés visibles en perspective)
                const stretcherDepth = 0.028;
                const stretcher = new THREE.Mesh(
                    new THREE.BoxGeometry(width * 0.995, height * 0.995, stretcherDepth),
                    new THREE.MeshStandardMaterial({
                        color: 0x8a7355,
                        roughness: 0.9,
                        metalness: 0.0
                    })
                );
                stretcher.position.z = -stretcherDepth / 2 - 0.002;
                stretcher.castShadow = true;
                stretcher.receiveShadow = true;
                paintingGroup.add(stretcher);

                const paintLayer = new THREE.Mesh(geometry, paintMaterial);
                paintLayer.position.z = 0.001;
                paintLayer.castShadow = false;
                paintLayer.receiveShadow = true;
                paintLayer.renderOrder = 1;
                paintLayer.userData.isPaintLayer = true;
                paintingGroup.add(paintLayer);

                const backPainting = new THREE.Mesh(geometry, sharedBackMaterial);
                backPainting.rotation.y = Math.PI;
                backPainting.position.z = -stretcherDepth - 0.004;
                backPainting.castShadow = true;
                backPainting.receiveShadow = true;
                backPainting.renderOrder = 0;
                paintingGroup.add(backPainting);
                
                // Positionner le tableau
                paintingGroup.position.set(position.x, position.y, position.z);
                if (position.rotation !== undefined) {
                    paintingGroup.rotation.y = position.rotation;
                }
                paintingGroup.userData.artwork = artwork;
                // Stocker la hauteur et largeur du tableau pour calculer la position des spots
                paintingGroup.userData.paintingHeight = height;
                paintingGroup.userData.paintingWidth = width;
                
                // Obtenir un style de cadre varié basé sur l'index de l'œuvre
                const artworkIndex = artworksData.findIndex(a => a.id === artwork.id);
                const frameStyle = getFrameStyle(artworkIndex !== -1 ? artworkIndex : Math.floor(Math.random() * 8));
                const frame = createFrame(width, height, frameStyle);
                frame.position.copy(paintingGroup.position);
                // Ajuster la position Z du cadre selon l'orientation
                if (position.rotation === Math.PI / 2) {
                    // Mur gauche : cadre légèrement à droite
                    frame.position.x = paintingGroup.position.x + 0.01;
                } else if (position.rotation === -Math.PI / 2) {
                    // Mur droit : cadre légèrement à gauche
                    frame.position.x = paintingGroup.position.x - 0.01;
                } else {
                    // Mur arrière : cadre légèrement devant
                    frame.position.z = paintingGroup.position.z - 0.01;
                }
                frame.rotation.copy(paintingGroup.rotation);
                
                // Stocker l'index de l'œuvre pour garantir la correspondance (artworkIndex déjà déclaré plus haut)
                if (artworkIndex !== -1 && artworkIndex < paintings.length) {
                    paintings[artworkIndex] = paintingGroup;
                    paintingFrames[artworkIndex] = frame;
                } else {
                    console.warn('Index non trouvé pour l\'œuvre:', artwork.id);
                    paintings.push(paintingGroup);
                    paintingFrames.push(frame);
                }
                
                scene.add(paintingGroup);
                scene.add(frame);
                
                resolve();
            },
            (progress) => {
                // Progression du chargement (optionnel)
            },
            (error) => {
                console.error('Erreur lors du chargement de l\'image:', imagePath, error);
                // Créer un tableau placeholder pour ne pas bloquer les autres
                const placeholderGeometry = new THREE.PlaneGeometry(2, 2);
                const placeholderMaterial = new THREE.MeshStandardMaterial({
                    color: 0x888888,
                    roughness: 0.8
                });
                const placeholder = new THREE.Mesh(placeholderGeometry, placeholderMaterial);
                placeholder.position.set(position.x, position.y, position.z);
                placeholder.userData.artwork = artwork;
                
                // Stocker l'index de l'œuvre pour garantir la correspondance
                const artworkIndex = artworksData.findIndex(a => a.id === artwork.id);
                if (artworkIndex !== -1 && artworkIndex < paintings.length) {
                    paintings[artworkIndex] = placeholder;
                } else {
                    console.warn('Index non trouvé pour l\'œuvre placeholder:', artwork.id);
                    paintings.push(placeholder);
                }
                
                scene.add(placeholder);
                resolve(); // Résoudre quand même pour ne pas bloquer les autres
            }
        );
    });
}

// Fonction pour positionner les tableaux sur les murs
function positionPaintings() {
    if (artworksData.length === 0) return;
    
    const roomWidth = 60;
    const roomDepth = 50;
    const paintingHeight = 1.5;
    const wallSpacing = 0.05; // Légèrement devant le mur
    const wallMargin = 3; // Marge depuis les coins des murs
    
    // Limiter le nombre de tableaux pour éviter de dépasser la limite WebGL (MAX_FRAGMENT_UNIFORM_VECTORS)
    // Chaque tableau consomme des uniformes, donc on limite à 20 tableaux maximum
    const MAX_PAINTINGS = 20;
    if (artworksData.length > MAX_PAINTINGS) {
        console.warn(
            `Galerie 3D: ${artworksData.length} œuvres demandées, affichage limité à ${MAX_PAINTINGS} (limite WebGL).`
        );
    }
    const limitedArtworks = artworksData.slice(0, MAX_PAINTINGS);
    
    // Répartir les tableaux sur les 4 murs de manière équilibrée
    const totalPaintings = limitedArtworks.length;
    const paintingsPerWall = Math.ceil(totalPaintings / 4);
    
    // Initialiser le tableau paintings avec la bonne taille
    paintings = new Array(totalPaintings).fill(null);
    paintingFrames = new Array(totalPaintings).fill(null);
    
    const promises = [];
    
    // Calculer l'espacement dynamique pour chaque mur selon le nombre de tableaux
    // Avec un espacement minimum réduit pour permettre plus de tableaux
    const calculateSpacing = (wallPaintings, wallLength) => {
        if (wallPaintings <= 1) return 0;
        const availableLength = wallLength - (wallMargin * 2);
        const minSpacing = 2; // Espacement minimum réduit entre les tableaux
        const calculatedSpacing = availableLength / (wallPaintings - 1);
        // Utiliser le maximum entre l'espacement calculé et l'espacement minimum
        return Math.max(calculatedSpacing, minSpacing);
    };
    
    limitedArtworks.forEach((artwork, index) => {
        let position;
        const wallNumber = Math.floor(index / paintingsPerWall);
        const wallIndex = index % paintingsPerWall;
        
        if (wallNumber === 0) {
            // Mur arrière (de gauche à droite)
            const wallPaintings = Math.min(paintingsPerWall, totalPaintings);
            const wallLength = roomWidth;
            const spacing = calculateSpacing(wallPaintings, wallLength);
            const startX = -(wallLength / 2) + wallMargin;
            
            position = {
                x: startX + wallIndex * spacing,
                y: paintingHeight,
                z: -roomDepth / 2 + wallSpacing,
                rotation: 0 // Face vers l'intérieur de la salle
            };
        } else if (wallNumber === 1) {
            // Mur droit (de l'arrière vers l'avant)
            const remainingPaintings = totalPaintings - paintingsPerWall;
            const wallPaintings = Math.min(paintingsPerWall, remainingPaintings);
            const wallLength = roomDepth;
            const spacing = calculateSpacing(wallPaintings, wallLength);
            const startZ = -roomDepth / 2 + wallMargin;
            
            position = {
                x: roomWidth / 2 - wallSpacing,
                y: paintingHeight,
                z: startZ + wallIndex * spacing,
                rotation: -Math.PI / 2 // Rotation de -90° pour faire face à la salle
            };
        } else if (wallNumber === 2) {
            // Mur avant (de droite à gauche, face vers l'intérieur)
            const remainingPaintings = totalPaintings - (paintingsPerWall * 2);
            const wallPaintings = Math.min(paintingsPerWall, remainingPaintings);
            const wallLength = roomWidth;
            const spacing = calculateSpacing(wallPaintings, wallLength);
            const startX = (wallLength / 2) - wallMargin;
            
            position = {
                x: startX - wallIndex * spacing,
                y: paintingHeight,
                z: roomDepth / 2 - wallSpacing,
                rotation: Math.PI // Rotation de 180° pour faire face à la salle
            };
        } else {
            // Mur gauche (de l'avant vers l'arrière)
            const remainingPaintings = totalPaintings - (paintingsPerWall * 3);
            const wallPaintings = Math.min(paintingsPerWall, remainingPaintings);
            const wallLength = roomDepth;
            const spacing = calculateSpacing(wallPaintings, wallLength);
            const startZ = (roomDepth / 2) - wallMargin;
            
            position = {
                x: -roomWidth / 2 + wallSpacing,
                y: paintingHeight,
                z: startZ - wallIndex * spacing,
                rotation: Math.PI / 2 // Rotation de 90° pour faire face à la salle
            };
        }
        
        promises.push(loadPainting(artwork, position));
    });
    
    return Promise.all(promises);
}

// Fonction pour configurer l'éclairage
function setupLights(configName) {
    // Nettoyer les lumières existantes
    spotLights.forEach(light => {
        scene.remove(light);
        if (light.target) scene.remove(light.target);
    });
    spotHelpers.forEach(helper => scene.remove(helper));
    spotMeshes.forEach(mesh => scene.remove(mesh));
    spotLights = [];
    spotHelpers = [];
    spotMeshes = [];
    
    if (ambientLight) scene.remove(ambientLight);
    ambientLight = null;
    if (hemisphereLight) scene.remove(hemisphereLight);
    hemisphereLight = null;
    fillLights.forEach(light => scene.remove(light));
    fillLights = [];
    fillLight = null; // Réinitialiser pour compatibilité
    if (directionalLight) {
        scene.remove(directionalLight);
        if (directionalLight.target) scene.remove(directionalLight.target);
    }
    if (areaLight) scene.remove(areaLight);
    
    const config = lightConfigurations[configName];
    if (!config) return;
    
    currentLightConfigName = configName;
    
    const roomWidth = 60;
    const roomDepth = 50;
    const ceilingHeight = 3; // Hauteur du plafond à 3m
    const paintingHeight = 1.5;
    
    // Lumière ambiante douce (complétée par HemisphereLight)
    if (config.ambientLight && config.ambientLight.enabled) {
        ambientLight = new THREE.AmbientLight(
            config.ambientLight.color,
            config.ambientLight.intensity
        );
        scene.add(ambientLight);
    }

    if (config.hemisphereLight && config.hemisphereLight.enabled) {
        hemisphereLight = new THREE.HemisphereLight(
            config.hemisphereLight.skyColor,
            config.hemisphereLight.groundColor,
            config.hemisphereLight.intensity
        );
        hemisphereLight.position.set(0, ceilingHeight, 0);
        scene.add(hemisphereLight);
    }
    
    // Lumière de remplissage - Point lights stratégiques pour éclairer toute la salle
    if (config.fillLight && config.fillLight.enabled) {
        // Utiliser plusieurs point lights positionnées stratégiquement pour couvrir toute la salle
        // sans avoir besoin de trop de spots avec ombres (coûteux en performance)
        // Positionner les fill lights juste sous le plafond (à 2.8m pour un plafond à 3m)
        const fillLightHeight = ceilingHeight - 0.2; // Juste sous le plafond
        const fillLightPositions = [
            { x: -15, y: fillLightHeight, z: -12.5 },
            { x: 15, y: fillLightHeight, z: -12.5 },
            { x: -15, y: fillLightHeight, z: 12.5 },
            { x: 15, y: fillLightHeight, z: 12.5 },
            { x: 0, y: fillLightHeight, z: 0 }
        ];
        
        fillLightPositions.forEach((pos, index) => {
            const pointLight = new THREE.PointLight(
                config.fillLight.color,
                config.fillLight.intensity * 0.55,
                80,
                1.5
            );
            pointLight.position.set(pos.x, pos.y, pos.z);
            pointLight.castShadow = false; // Pas d'ombres pour les performances
            scene.add(pointLight);
            fillLights.push(pointLight);
            
            // Stocker la première comme fillLight principale pour compatibilité avec le code existant
            if (index === 0) {
                fillLight = pointLight;
            }
        });
    }
    
    // Spots - Optimisé pour la grande salle avec performance en tête
    if (config.spots && config.spots.enabled) {
        // Positionner les spots pour éclairer chaque tableau individuellement
        // Vérifier que les tableaux sont chargés
        const loadedPaintings = paintings.filter(p => p !== null);
        
        if (loadedPaintings.length === 0) {
            // Si aucun tableau n'est chargé, utiliser un éclairage par défaut
            // (peut arriver lors d'un changement de configuration avant le chargement)
            console.warn('Aucun tableau chargé, utilisation de l\'éclairage par défaut');
            return;
        }
        
        // Limiter le nombre de spots avec ombres pour les performances
        const maxShadowSpots = Math.min(12, loadedPaintings.length);
        let shadowSpotCount = 0;
        
        // Parcourir tous les tableaux chargés et créer 2 spots pour chacun (un de chaque côté)
        // Positionnement optimal selon les meilleures pratiques muséales :
        // - Angle d'incidence de 30° par rapport à la verticale
        // - Spots symétriques de chaque côté pour réduire les ombres
        // - Distance adaptée pour un éclairage uniforme
        
        loadedPaintings.forEach((painting, index) => {
            if (!painting) return; // Ignorer les tableaux non encore chargés
            
            const paintingPos = painting.position.clone();
            const paintingRot = painting.rotation.y;
            
            // Obtenir la hauteur et largeur réelles du tableau depuis userData
            const paintingActualHeight = painting.userData.paintingHeight || 2.0; // Fallback à 2m si non défini
            const paintingActualWidth = painting.userData.paintingWidth || 2.5; // Fallback à 2.5m si non défini
            const paintingCenterY = paintingPos.y; // Position du centre du tableau
            const paintingTopY = paintingPos.y + paintingActualHeight / 2; // Position du haut du tableau
            
            // Museum angle (ERCO / licht.de): incidence ≈ 30° from vertical.
            // Horizontal offset from wall: x = Δy · tan(30°).
            const optimalAngle = MUSEUM_ANGLE;
            const distanceFromCenter = (ceilingHeight - paintingCenterY) * Math.tan(optimalAngle);
            
            // Espacement horizontal optimal : les spots doivent être positionnés de manière symétrique
            // Pour un tableau, on place les spots à environ 40-50% de la largeur de chaque côté
            // Cela assure une couverture uniforme et réduit les ombres
            const spotHorizontalOffset = Math.max(
                paintingActualWidth * 0.4, // Au moins 40% de la largeur
                distanceFromCenter * 0.8   // Ou 80% de la distance calculée pour l'angle optimal
            );
            
            // Position Y du spot : au plafond ou légèrement en dessous selon l'angle optimal
            // Calculer la hauteur pour maintenir l'angle de 30° depuis le centre du tableau
            const spotY = Math.min(ceilingHeight - 0.1, paintingCenterY + distanceFromCenter / Math.tan(optimalAngle));
            
            // Calculer les positions des 2 spots (un de chaque côté du tableau)
            // Positionnement symétrique pour réduire les ombres portées
            let spot1X, spot1Z, spot2X, spot2Z;
            const spotDistanceFromWall = 1.15; // Plus loin du mur : spots au plafond, pas collés à la toile
            
            if (Math.abs(paintingRot - Math.PI / 2) < 0.1) {
                // Mur gauche : spots à droite du tableau, positionnés symétriquement
                // Distance depuis le mur ajustée pour l'angle optimal
                const distanceFromWall = Math.max(spotDistanceFromWall, distanceFromCenter * 0.6);
                spot1X = paintingPos.x + distanceFromWall;
                spot1Z = paintingPos.z - spotHorizontalOffset; // Spot gauche (vue depuis le tableau)
                spot2X = paintingPos.x + distanceFromWall;
                spot2Z = paintingPos.z + spotHorizontalOffset; // Spot droit (vue depuis le tableau)
            } else if (Math.abs(paintingRot + Math.PI / 2) < 0.1) {
                // Mur droit : spots à gauche du tableau, positionnés symétriquement
                const distanceFromWall = Math.max(spotDistanceFromWall, distanceFromCenter * 0.6);
                spot1X = paintingPos.x - distanceFromWall;
                spot1Z = paintingPos.z - spotHorizontalOffset; // Spot gauche
                spot2X = paintingPos.x - distanceFromWall;
                spot2Z = paintingPos.z + spotHorizontalOffset; // Spot droit
            } else if (Math.abs(paintingRot - Math.PI) < 0.1 || Math.abs(paintingRot + Math.PI) < 0.1) {
                // Mur avant : spots derrière le tableau, positionnés symétriquement
                const distanceFromWall = Math.max(spotDistanceFromWall, distanceFromCenter * 0.6);
                spot1X = paintingPos.x - spotHorizontalOffset; // Spot gauche
                spot1Z = paintingPos.z - distanceFromWall;
                spot2X = paintingPos.x + spotHorizontalOffset; // Spot droit
                spot2Z = paintingPos.z - distanceFromWall;
            } else {
                // Mur arrière : spots devant le tableau, positionnés symétriquement
                const distanceFromWall = Math.max(spotDistanceFromWall, distanceFromCenter * 0.6);
                spot1X = paintingPos.x - spotHorizontalOffset; // Spot gauche
                spot1Z = paintingPos.z + distanceFromWall;
                spot2X = paintingPos.x + spotHorizontalOffset; // Spot droit
                spot2Z = paintingPos.z + distanceFromWall;
            }
            
            // Créer les 2 spots pour ce tableau
            for (let spotIndex = 0; spotIndex < 2; spotIndex++) {
                const spotX = spotIndex === 0 ? spot1X : spot2X;
                const spotZ = spotIndex === 0 ? spot1Z : spot2Z;
                
                // SpotLight.angle = cone half-angle in radians (was wrongly tanθ×distance → near-black canvases)
                const beamAngle = Math.min(
                    Math.PI / 2 - 0.05,
                    config.spots.beamAngle || (32 * Math.PI / 180)
                );
                const slider = document.getElementById('spot-intensity-slider');
                const initialIntensity = slider ? parseFloat(slider.value) : config.spots.defaultIntensity;
                const spot = new THREE.SpotLight(
                    config.spots.colorTemperature,
                    initialIntensity * 2.8,
                    config.spots.distance,
                    beamAngle,
                    config.spots.penumbra,
                    config.spots.decay
                );
                
                // Positionner le spot avec l'angle optimal
                spot.position.set(spotX, spotY, spotZ);
                // Cibler le centre du tableau pour un éclairage uniforme
                spot.target.position.set(paintingPos.x, paintingCenterY, paintingPos.z);
                
                // Seulement quelques spots projettent des ombres pour les performances
                // Limiter à 1 spot avec ombre par tableau pour les performances
                if (shadowSpotCount < maxShadowSpots && spotIndex === 0) {
                    spot.castShadow = true;
                    spot.shadow.mapSize.width = 1024;
                    spot.shadow.mapSize.height = 1024;
                    spot.shadow.bias = -0.0002;
                    spot.shadow.normalBias = 0.04;
                    spot.shadow.radius = 6;
                    spot.shadow.camera.near = 0.3;
                    spot.shadow.camera.far = spot.distance;
                    shadowSpotCount++;
                } else {
                    spot.castShadow = false;
                }
                
                scene.add(spot);
                scene.add(spot.target);
                spotLights.push(spot);
                
                const helper = createLightHelper(spot);
                if (showHelpers) {
                    scene.add(helper);
                }
                spotHelpers.push(helper);
                
                // Spot mesh au plafond, orienté vers le tableau (plus de disques “plaqués” au mur)
                const spotTarget = new THREE.Vector3(paintingPos.x, paintingCenterY, paintingPos.z);
                const spotMesh = createSpotMesh(
                    new THREE.Vector3(spotX, Math.min(spotY, ceilingHeight - 0.05), spotZ),
                    new THREE.Color(config.spots.colorTemperature),
                    spotTarget
                );
                scene.add(spotMesh);
                spotMeshes.push(spotMesh);
            }
        });
        
        animationEnabled = config.spots.animated || false;
    }
    
    // Lumière de zone
    if (config.areaLight && config.areaLight.enabled) {
        areaLight = new THREE.RectAreaLight(
            config.areaLight.color,
            config.areaLight.intensity,
            config.areaLight.width,
            config.areaLight.height
        );
        areaLight.position.set(
            config.areaLight.position.x,
            config.areaLight.position.y,
            config.areaLight.position.z
        );
        areaLight.rotation.y = -Math.PI / 2;
        scene.add(areaLight);
        
        const helper = new RectAreaLightHelper(areaLight);
        if (showHelpers) {
            scene.add(helper);
        }
        lightHelpers.push(helper);
    }
    
    // Appliquer le mode "spots uniquement" si activé (sans récursion)
    if (spotOnlyMode) {
        if (ambientLight) {
            ambientLight.intensity = 0;
        }
        if (hemisphereLight) {
            hemisphereLight.intensity = 0;
        }
        fillLights.forEach(light => {
            light.intensity = 0;
        });
        const slider = document.getElementById('spot-intensity-slider');
        if (slider && config.spots && config.spots.enabled && spotLights.length > 0) {
            const currentSliderValue = parseFloat(slider.value);
            const multiplier = 1.5;
            const newIntensity = Math.min(currentSliderValue * multiplier, parseFloat(slider.max));
            spotLights.forEach(spot => {
                spot.intensity = newIntensity * 2.8;
            });
        }
    }
}

// Fonction pour mettre à jour l'affichage du tableau actuel
function updateCurrentPaintingDisplay() {
    if (artworksData.length === 0) return;
    
    const artwork = artworksData[currentPaintingIndex];
    document.getElementById('artwork-title').textContent = artwork.title;
    document.getElementById('artwork-artist').textContent = artwork.artist;
    
    // Afficher les dimensions si disponibles
    const dimensionsElement = document.getElementById('artwork-dimensions');
    if (dimensionsElement) {
        if (artwork.height && artwork.width) {
            dimensionsElement.textContent = `${artwork.width} × ${artwork.height} cm`;
            dimensionsElement.style.display = 'block';
        } else {
            dimensionsElement.style.display = 'none';
        }
    }
    
    document.getElementById('artwork-counter').textContent = `${currentPaintingIndex + 1} / ${artworksData.length}`;
    
    // Mettre à jour les boutons de navigation
    document.getElementById('prev-artwork').disabled = currentPaintingIndex === 0;
    document.getElementById('next-artwork').disabled = currentPaintingIndex === artworksData.length - 1;
    
    // Centrer la caméra sur le tableau actuel
    if (paintings[currentPaintingIndex]) {
        const painting = paintings[currentPaintingIndex];
        // Calculer la position de la caméra selon l'orientation du tableau
        const paintingPos = painting.position.clone();
        const paintingRot = painting.rotation.y;
        
        let targetPosition;
        if (Math.abs(paintingRot - Math.PI / 2) < 0.1) {
            // Mur gauche : caméra à droite du tableau
            targetPosition = new THREE.Vector3(
                paintingPos.x + 3,
                paintingPos.y,
                paintingPos.z
            );
        } else if (Math.abs(paintingRot + Math.PI / 2) < 0.1) {
            // Mur droit : caméra à gauche du tableau
            targetPosition = new THREE.Vector3(
                paintingPos.x - 3,
                paintingPos.y,
                paintingPos.z
            );
        } else if (Math.abs(paintingRot - Math.PI) < 0.1 || Math.abs(paintingRot + Math.PI) < 0.1) {
            // Mur avant : caméra derrière le tableau
            targetPosition = new THREE.Vector3(
                paintingPos.x,
                paintingPos.y,
                paintingPos.z - 3
            );
        } else {
            // Mur arrière : caméra devant le tableau
            targetPosition = new THREE.Vector3(
                paintingPos.x,
                paintingPos.y,
                paintingPos.z + 3
            );
        }
        
        // Animation douce de la caméra
        animateCameraTo(targetPosition, paintingPos, paintingRot);
    }
}

// Fonction pour animer la caméra vers une position
function animateCameraTo(targetPosition, paintingPosition = null, paintingRotation = 0) {
    const startPosition = camera.position.clone();
    const startTarget = controls.target.clone();
    const duration = 1000; // 1 seconde
    const startTime = Date.now();
    
    // Calculer la cible de la caméra selon l'orientation du tableau
    let targetLookAt;
    if (paintingPosition) {
        // Regarder vers le centre du tableau
        targetLookAt = paintingPosition.clone();
    } else {
        // Par défaut, regarder vers le centre de la salle
        targetLookAt = new THREE.Vector3(0, 1.5, -12.5);
    }
    
    function animate() {
        const elapsed = Date.now() - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const easeProgress = 1 - Math.pow(1 - progress, 3); // Ease out cubic
        
        camera.position.lerpVectors(startPosition, targetPosition, easeProgress);
        controls.target.lerpVectors(startTarget, targetLookAt, easeProgress);
        controls.update();
        
        if (progress < 1) {
            requestAnimationFrame(animate);
        }
    }
    
    animate();
}

// Fonction d'initialisation
async function init() {
    try {
        const container = document.getElementById('canvas-container');
        if (!container) {
            console.error('Canvas container not found');
            return;
        }
        
        // Charger les données des œuvres depuis le JSON
        artworksData = await getFilteredArtworks();
        
        if (artworksData.length === 0) {
            document.getElementById('loading').textContent = 'Erreur: Aucune œuvre spécifiée';
            return;
        }
        
        // Scène
        scene = new THREE.Scene();
        scene.background = new THREE.Color(0xf3efe6); // Ivoire musée (évite le “vide” gris)
        // Brouillard léger seulement : 0.015 lessivait murs/sol en gris
        scene.fog = new THREE.FogExp2(0xf3efe6, GALLERY_FOG_DENSITY);
        
        // Caméra
        camera = new THREE.PerspectiveCamera(
            45,
            window.innerWidth / window.innerHeight,
            0.1,
            1000
        );
        // Positionner la caméra au centre de la salle agrandie
        camera.position.set(0, 1.5, 15);
        
        // Renderer
        renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: 'high-performance',
            alpha: false,
            stencil: false,
            depth: true
        });
        renderer.setSize(window.innerWidth, window.innerHeight);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = GALLERY_EXPOSURE;
        renderer.outputColorSpace = THREE.SRGBColorSpace;

        // Shared PBR maps for varnish + weave (created once for all paintings)
        ensureSharedEnvironmentMap();
        ensureSharedCanvasNormalMap();
        ensureSharedCanvasRoughnessMap();
        ensureSharedClearcoatNormalMap();
        
        container.appendChild(renderer.domElement);
        
        // Contrôles
        controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.05;
        controls.minDistance = 0.2; // Distance minimale de 20cm pour ne pas passer de l'autre côté
        controls.maxDistance = 150; // Distance maximale augmentée pour zoomer très loin
        controls.zoomSpeed = 3.0; // Zoom beaucoup plus puissant
        controls.target.set(0, 1.5, -25); // Cible au centre de la salle agrandie
        
        // Sol, murs, plinthes/cimaise et plafond
        const floor = createGalleryFloor();
        scene.add(floor);
        
        const walls = createGalleryWalls();
        scene.add(walls);

        const trim = createGalleryTrim();
        scene.add(trim);
        
        const ceiling = createGalleryCeiling();
        scene.add(ceiling);
        
        // Charger les tableaux d'abord, puis configurer l'éclairage
        positionPaintings().then(() => {
            // Éclairage configuré après le chargement des tableaux pour pouvoir les cibler
            changeLightConfiguration('gallery-spots');
            
            document.getElementById('loading').style.display = 'none';
            updateCurrentPaintingDisplay();
            animate();
        }).catch((error) => {
            console.error('Erreur lors du chargement des tableaux:', error);
            document.getElementById('loading').textContent = 'Erreur lors du chargement';
        });
        
        // Event listeners
        setupEventListeners();
        
    } catch (error) {
        console.error('Erreur lors de l\'initialisation:', error);
        document.getElementById('loading').textContent = 'Erreur lors de l\'initialisation';
    }
}

// Fonction pour changer de configuration d'éclairage
function changeLightConfiguration(configName) {
    if (!lightConfigurations[configName]) {
        console.error(`Configuration "${configName}" non trouvée`);
        return;
    }
    
    const config = lightConfigurations[configName];
    currentLightConfigName = configName;
    
    // Activer/désactiver l'animation selon la configuration
    animationEnabled = (config.spots && config.spots.animated === true);
    if (!animationEnabled) {
        animationTime = 0; // Réinitialiser le temps d'animation
    }
    
    // Sauvegarder l'état actuel du toggle "spots uniquement" avant le changement
    const spotOnlyToggle = document.getElementById('spot-only-toggle');
    const wasSpotOnlyModeActive = spotOnlyToggle ? spotOnlyToggle.checked : false;
    
    // Sauvegarder l'intensité actuelle si applicable
    let currentIntensity = 1.0;
    const slider = document.getElementById('spot-intensity-slider');
    if (slider) {
        currentIntensity = parseFloat(slider.value);
    }
    
    // Appliquer la nouvelle configuration
    setupLights(configName);
    
    // Mettre à jour l'UI
    const select = document.getElementById('light-config-select');
    if (select) {
        select.value = configName;
    }
    
    // Adapter le slider selon la configuration - TOUJOURS actif pour les configurations avec spots
    if (slider) {
        if (config.spots && config.spots.enabled) {
            // Configuration avec spots - slider toujours actif
            slider.min = '0';
            slider.max = '5'; // Augmenté de 3 à 5 pour plus de puissance
            slider.step = '0.1';
            // Conserver la valeur actuelle du slider si elle existe, sinon utiliser la valeur par défaut
            if (!slider.value || parseFloat(slider.value) === 0) {
                slider.value = config.spots.defaultIntensity;
            }
            slider.disabled = false; // S'assurer que le slider est actif
            const label = slider.previousElementSibling;
            if (label && label.querySelector('span')) {
                label.querySelector('span').textContent = 'Intensité des spots';
            }
        } else {
            // Configuration sans spots - désactiver le slider
            slider.disabled = true;
        }
        
        // Mettre à jour l'affichage
        const valueDisplay = document.getElementById('spot-intensity-value');
        if (valueDisplay) {
            valueDisplay.textContent = parseFloat(slider.value).toFixed(1);
        }
        
        // Appliquer l'intensité aux spots avec multiplicateur plus puissant
        if (config.spots && config.spots.enabled) {
            const intensity = parseFloat(slider.value);
            spotLights.forEach(spot => {
                spot.intensity = intensity * 2.5; // Intensité plus puissante (augmentée de 1.2 à 2.5)
            });
        }
    }
    
    // Adapter le mode "spots uniquement" selon la configuration
    if (spotOnlyToggle) {
        // Vérifier si la configuration a un éclairage principal (spots)
        const hasMainLight = (config.spots && config.spots.enabled);
        
        if (hasMainLight) {
            spotOnlyToggle.disabled = false;
            // Mettre à jour le label selon la configuration
            const label = document.getElementById('spot-only-label');
            if (label) {
                if (config.spots && config.spots.enabled) {
                    label.textContent = 'Mode spots uniquement';
                }
            }
            
            // Réappliquer le mode "spots uniquement" si il était activé avant le changement
            if (wasSpotOnlyModeActive) {
                spotOnlyToggle.checked = true;
                toggleSpotOnlyMode(true);
            } else {
                // S'assurer que le toggle est désactivé et que le mode normal est appliqué
                spotOnlyToggle.checked = false;
                toggleSpotOnlyMode(false);
            }
        } else {
            // Configuration sans spots : désactiver le toggle et le mode
            spotOnlyToggle.checked = false;
            spotOnlyToggle.disabled = true;
            toggleSpotOnlyMode(false);
        }
    }
}

// Fonction pour basculer entre le mode normal et le mode "spots uniquement"
// S'adapte à la configuration active
function toggleSpotOnlyMode(enabled) {
    const wasInSpotOnlyMode = spotOnlyMode;
    spotOnlyMode = enabled;
    
    const config = lightConfigurations[currentLightConfigName];
    if (!config) return;
    
    if (enabled) {
        // Mode "spots uniquement" : éteindre la lumière ambiante et les fill lights
        if (ambientLight) {
            ambientLight.intensity = 0;
        }
        // Éteindre toutes les fill lights
        fillLights.forEach(light => {
            light.intensity = 0;
        });
        
        if (hemisphereLight) {
            hemisphereLight.intensity = 0;
        }

        // Réduire l'exposition du tone mapping pour un effet plus dramatique
        if (renderer) {
            renderer.toneMappingExposure = 1.15;
        }
        
        // Augmenter modérément l'intensité des spots (mais pas trop pour garder le contraste)
        const slider = document.getElementById('spot-intensity-slider');
        const currentSliderValue = slider ? parseFloat(slider.value) : 1.0;
        const multiplier = 1.3; // Multiplicateur réduit pour garder plus de contraste
        const newIntensity = Math.min(currentSliderValue * multiplier, parseFloat(slider ? slider.max : 5));
        
        if (config.spots && config.spots.enabled && spotLights.length > 0) {
            // Configuration avec spots : augmenter modérément les spots
            spotLights.forEach(spot => {
                spot.intensity = newIntensity * 2.8;
            });
        }
        
        // Mettre à jour l'affichage du slider
        const valueDisplay = document.getElementById('spot-intensity-value');
        if (valueDisplay) {
            valueDisplay.textContent = newIntensity.toFixed(1);
        }
    } else {
        // Mode normal : rallumer la lumière ambiante et les fill lights
        if (ambientLight && config.ambientLight && config.ambientLight.enabled) {
            ambientLight.intensity = config.ambientLight.intensity;
        }
        if (hemisphereLight && config.hemisphereLight && config.hemisphereLight.enabled) {
            hemisphereLight.intensity = config.hemisphereLight.intensity;
        }
        // Rétablir toutes les fill lights
        if (config.fillLight && config.fillLight.enabled) {
            const baseIntensity = config.fillLight.intensity * 0.55;
            fillLights.forEach(light => {
                light.intensity = baseIntensity;
            });
        }
        
        if (renderer) {
            renderer.toneMappingExposure = GALLERY_EXPOSURE;
        }
        
        // Restaurer l'intensité normale des spots
        const slider = document.getElementById('spot-intensity-slider');
        if (slider) {
            const currentIntensity = parseFloat(slider.value);
            // Si on était en mode "spots uniquement", diviser par le multiplicateur
            const originalIntensity = wasInSpotOnlyMode ? currentIntensity / 1.3 : currentIntensity;
            
            if (config.spots && config.spots.enabled && spotLights.length > 0) {
                spotLights.forEach(spot => {
                    spot.intensity = originalIntensity * 2.8;
                });
            }
            
            // Mettre à jour l'affichage
            const valueDisplay = document.getElementById('spot-intensity-value');
            if (valueDisplay) {
                valueDisplay.textContent = originalIntensity.toFixed(1);
            }
        }
    }
}

// Fonction pour basculer l'affichage des helpers
function toggleHelpers(enabled) {
    showHelpers = enabled;
    
    // Ajouter ou retirer tous les helpers de lumière de la scène
    lightHelpers.forEach(helper => {
        if (enabled) {
            if (!scene.children.includes(helper)) {
                scene.add(helper);
            }
        } else {
            scene.remove(helper);
        }
    });
    
    // Ajouter ou retirer les helpers de spots
    spotHelpers.forEach(helper => {
        if (enabled) {
            if (!scene.children.includes(helper)) {
                scene.add(helper);
            }
        } else {
            scene.remove(helper);
        }
    });
}

// Fonction pour basculer l'affichage des overlays
function toggleOverlays() {
    const container = document.getElementById('canvas-container');
    if (container) {
        container.classList.toggle('overlays-hidden');
    }
}

// Fonction pour configurer les event listeners
function setupEventListeners() {
    // Fermeture
    document.getElementById('gallery-close').addEventListener('click', () => {
        window.close();
    });
    
    // Toggle overlays
    const toggleOverlaysBtn = document.getElementById('toggle-overlays');
    if (toggleOverlaysBtn) {
        toggleOverlaysBtn.addEventListener('click', toggleOverlays);
    }
    
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            window.close();
        } else if (e.key === 'h' || e.key === 'H') {
            toggleOverlays();
        } else if (e.key === 'ArrowLeft') {
            navigateToPainting(currentPaintingIndex - 1);
        } else if (e.key === 'ArrowRight') {
            navigateToPainting(currentPaintingIndex + 1);
        }
    });
    
    // Navigation
    document.getElementById('prev-artwork').addEventListener('click', () => {
        navigateToPainting(currentPaintingIndex - 1);
    });
    
    document.getElementById('next-artwork').addEventListener('click', () => {
        navigateToPainting(currentPaintingIndex + 1);
    });
    
    // Éclairage
    document.getElementById('light-config-select').addEventListener('change', (e) => {
        changeLightConfiguration(e.target.value);
    });
    
    document.getElementById('spot-intensity-slider').addEventListener('input', (e) => {
        const intensity = parseFloat(e.target.value);
        // Si on est en mode spots uniquement, appliquer le multiplicateur
        const actualIntensity = spotOnlyMode ? Math.min(intensity * 1.5, 5.0) : intensity;
        document.getElementById('spot-intensity-value').textContent = intensity.toFixed(1);
        spotLights.forEach(spot => {
            // Intensité plus puissante : multiplier par 2.5 au lieu de 1.2
            spot.intensity = actualIntensity * 2.5;
        });
    });
    
    // Toggle "spots uniquement"
    const spotOnlyToggle = document.getElementById('spot-only-toggle');
    if (spotOnlyToggle) {
        spotOnlyToggle.addEventListener('change', (e) => {
            toggleSpotOnlyMode(e.target.checked);
        });
    }
    
    // Toggle "afficher les helpers"
    const showHelpersToggle = document.getElementById('show-helpers-toggle');
    if (showHelpersToggle) {
        showHelpersToggle.checked = showHelpers; // Synchroniser avec l'état actuel
        showHelpersToggle.addEventListener('change', (e) => {
            toggleHelpers(e.target.checked);
        });
    }
    
    // Redimensionnement
    window.addEventListener('resize', () => {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    });
}

// Fonction pour naviguer vers un tableau
function navigateToPainting(index) {
    if (index < 0 || index >= artworksData.length) return;
    
    currentPaintingIndex = index;
    updateCurrentPaintingDisplay();
}

// Fonction d'animation
function animate() {
    requestAnimationFrame(animate);
    
    controls.update();
    
    // Animation des spots si activée
    if (animationEnabled) {
        const config = lightConfigurations[currentLightConfigName];
        const animationType = config?.spots?.animationType || 'show';
        
        if (animationType === 'caterpillar') {
            // Animation chenille : les spots s'allument et s'éteignent séquentiellement
            animationTime += 0.015; // Vitesse de l'animation
            const cycleDuration = 4; // Durée d'un cycle complet (en secondes)
            const totalSpots = spotLights.length;
            
            spotLights.forEach((spot, index) => {
                // Calculer la phase de chaque spot (décalage dans le cycle)
                const phase = (animationTime + (index / totalSpots) * cycleDuration) % cycleDuration;
                
                // Fonction d'intensité : monte, reste allumé, puis descend
                let intensity = 0;
                if (phase < 0.5) {
                    // Montée : 0 à 1 sur 0.5 secondes
                    intensity = phase * 2;
                } else if (phase < 1.5) {
                    // Allumé : reste à 1 pendant 1 seconde
                    intensity = 1.0;
                } else if (phase < 2.0) {
                    // Descente : 1 à 0 sur 0.5 secondes
                    intensity = 1.0 - (phase - 1.5) * 2;
                } else {
                    // Éteint : reste à 0 pendant 2 secondes
                    intensity = 0.0;
                }
                
                // Appliquer l'intensité avec un peu de variation pour plus de réalisme
                // Utiliser la valeur du slider pour respecter le contrôle utilisateur
                const slider = document.getElementById('spot-intensity-slider');
                const sliderIntensity = slider ? parseFloat(slider.value) : config.spots.defaultIntensity;
                const baseIntensity = sliderIntensity * 2.5; // Intensité plus puissante
                spot.intensity = intensity * baseIntensity;
                
                // Légère variation de couleur pour l'effet
                if (intensity > 0.1) {
                    const colorVariation = Math.sin(phase * Math.PI * 2) * 0.05;
                    const r = ((config.spots.colorTemperature >> 16) & 0xff) / 255;
                    const g = ((config.spots.colorTemperature >> 8) & 0xff) / 255;
                    const b = (config.spots.colorTemperature & 0xff) / 255;
                    spot.color.setRGB(
                        Math.max(0, Math.min(1, r + colorVariation)),
                        Math.max(0, Math.min(1, g + colorVariation * 0.5)),
                        Math.max(0, Math.min(1, b + colorVariation * 0.3))
                    );
                } else {
                    spot.color.setHex(config.spots.colorTemperature);
                }
                
                // Mettre à jour le helper avec la nouvelle couleur et opacité
                if (spotHelpers[index]) {
                    scene.remove(spotHelpers[index]);
                    spotHelpers[index] = createLightHelper(spot);
                    if (showHelpers) {
                        scene.add(spotHelpers[index]);
                    }
                }
                
                // Mettre à jour la couleur du spot visuel
                if (spotMeshes[index]) {
                    spotMeshes[index].traverse((child) => {
                        if (child.isMesh && child.material) {
                            if (child.material.emissive !== undefined) {
                                child.material.emissive.copy(spot.color);
                                child.material.color.copy(spot.color);
                                // Ajuster l'intensité émissive selon l'intensité du spot
                                if (child.material.emissiveIntensity !== undefined) {
                                    const normalizedIntensity = Math.min(spot.intensity / (config.spots.defaultIntensity * 2.5), 1.5);
                                    child.material.emissiveIntensity = normalizedIntensity * 0.8;
                                }
                            }
                        }
                    });
                }
            });
        } else {
            // Animation "show" adaptée à la grande salle avec mouvements dynamiques
            // Chaque spot a des mouvements variés et synchronisés pour créer un spectacle immersif
            animationTime += 0.016; // Incrémenter le temps (environ 60 FPS)
            
            const ceilingHeight = 3; // Hauteur du plafond à 3m (définie localement pour l'animation)
            const loadedPaintings = paintings.filter(p => p !== null);
            
            spotLights.forEach((spot, index) => {
                // Calculer l'index du tableau et l'index du spot dans ce tableau
                // Il y a 2 spots par tableau, donc :
                const paintingIndex = Math.floor(index / 2);
                const spotIndexInPainting = index % 2;
                
                // Trouver le tableau correspondant à ce spot
                const painting = loadedPaintings[paintingIndex];
                if (!painting) return;
                
                const paintingPos = painting.position.clone();
                const paintingRot = painting.rotation.y;
                
                // Mouvements variés selon l'index pour créer de la diversité
                const movementType = paintingIndex % 4; // 4 types de mouvements différents
                const phase = (paintingIndex / loadedPaintings.length) * Math.PI * 2; // Déphasage entre les tableaux
                const spotPhase = spotIndexInPainting * Math.PI; // Déphasage entre les 2 spots du même tableau
                
                // Paramètres de mouvement adaptés à la grande salle
                const baseRadius = 3.5; // Rayon de base plus grand pour la grande salle
                const speed = 0.35 + (paintingIndex % 3) * 0.15; // Vitesses variées (0.35 à 0.65)
                const angle = animationTime * speed + phase + spotPhase;
                
                // Rayon variable pour créer des ellipses et des figures de 8
                const radiusVariation = 0.3;
                const radiusX = baseRadius * (1 + Math.sin(animationTime * 0.5 + phase) * radiusVariation);
                const radiusZ = baseRadius * (1 + Math.cos(animationTime * 0.7 + phase) * radiusVariation);
                
                // Obtenir les dimensions réelles du tableau depuis userData
                const paintingActualHeightAnim = painting.userData.paintingHeight || 2.0;
                const paintingActualWidthAnim = painting.userData.paintingWidth || 2.5;
                const paintingCenterYAnim = paintingPos.y;
                
                // Calculer la position optimale avec angle de 30°
                const optimalAngleAnim = 30 * Math.PI / 180;
                const distanceFromCenterAnim = (ceilingHeight - paintingCenterYAnim) * Math.tan(optimalAngleAnim);
                const spotHorizontalOffsetAnim = Math.max(
                    paintingActualWidthAnim * 0.4,
                    distanceFromCenterAnim * 0.8
                );
                
                // Calculer la position de base du spot selon l'orientation du tableau et son index (gauche/droit)
                let baseOffsetX, baseOffsetZ;
                const spotDistanceFromWallAnim = 0.5;
                const distanceFromWallAnim = Math.max(spotDistanceFromWallAnim, distanceFromCenterAnim * 0.6);
                
                if (Math.abs(paintingRot - Math.PI / 2) < 0.1) {
                    // Mur gauche : spots à droite du tableau
                    baseOffsetX = distanceFromWallAnim;
                    baseOffsetZ = spotIndexInPainting === 0 ? -spotHorizontalOffsetAnim : spotHorizontalOffsetAnim;
                } else if (Math.abs(paintingRot + Math.PI / 2) < 0.1) {
                    // Mur droit : spots à gauche du tableau
                    baseOffsetX = -distanceFromWallAnim;
                    baseOffsetZ = spotIndexInPainting === 0 ? -spotHorizontalOffsetAnim : spotHorizontalOffsetAnim;
                } else if (Math.abs(paintingRot - Math.PI) < 0.1 || Math.abs(paintingRot + Math.PI) < 0.1) {
                    // Mur avant : spots derrière le tableau
                    baseOffsetX = spotIndexInPainting === 0 ? -spotHorizontalOffsetAnim : spotHorizontalOffsetAnim;
                    baseOffsetZ = -distanceFromWallAnim;
                } else {
                    // Mur arrière : spots devant le tableau
                    baseOffsetX = spotIndexInPainting === 0 ? -spotHorizontalOffsetAnim : spotHorizontalOffsetAnim;
                    baseOffsetZ = distanceFromWallAnim;
                }
                
                // Mouvements variés selon le type de mouvement
                let offsetX, offsetZ;
                let movementX, movementZ;
                
                switch (movementType) {
                    case 0:
                        // Mouvement circulaire classique
                        movementX = Math.cos(angle) * radiusX;
                        movementZ = Math.sin(angle) * radiusZ;
                        break;
                    case 1:
                        // Figure de 8 (lemniscate)
                        const t = angle;
                        movementX = radiusX * Math.sin(t);
                        movementZ = radiusZ * Math.sin(t) * Math.cos(t);
                        break;
                    case 2:
                        // Ellipse avec rotation
                        movementX = radiusX * Math.cos(angle) * Math.cos(animationTime * 0.3) - radiusZ * Math.sin(angle) * Math.sin(animationTime * 0.3);
                        movementZ = radiusX * Math.cos(angle) * Math.sin(animationTime * 0.3) + radiusZ * Math.sin(angle) * Math.cos(animationTime * 0.3);
                        break;
                    case 3:
                        // Mouvement en spirale
                        const spiralRadius = baseRadius * (0.5 + (angle % (Math.PI * 2)) / (Math.PI * 4));
                        movementX = Math.cos(angle) * spiralRadius;
                        movementZ = Math.sin(angle) * spiralRadius;
                        break;
                }
                
                // Adapter le mouvement selon l'orientation du mur
                if (Math.abs(paintingRot - Math.PI / 2) < 0.1) {
                    // Mur gauche : mouvement perpendiculaire au mur
                    offsetX = baseOffsetX + movementX * 0.4;
                    offsetZ = baseOffsetZ + movementZ * 0.8;
                } else if (Math.abs(paintingRot + Math.PI / 2) < 0.1) {
                    // Mur droit : mouvement perpendiculaire au mur
                    offsetX = baseOffsetX - movementX * 0.4;
                    offsetZ = baseOffsetZ + movementZ * 0.8;
                } else if (Math.abs(paintingRot - Math.PI) < 0.1 || Math.abs(paintingRot + Math.PI) < 0.1) {
                    // Mur avant : mouvement perpendiculaire au mur
                    offsetX = baseOffsetX + movementX * 0.8;
                    offsetZ = baseOffsetZ - movementZ * 0.4;
                } else {
                    // Mur arrière : mouvement perpendiculaire au mur
                    offsetX = baseOffsetX + movementX * 0.8;
                    offsetZ = baseOffsetZ + movementZ * 0.4;
                }
                
                // Position du spot avec mouvement circulaire
                // IMPORTANT : maintenir l'angle optimal de 30° même pendant l'animation
                const ceilingHeightAnim = 3; // Hauteur du plafond à 3m
                const optimalAngleAnim2 = 30 * Math.PI / 180;
                const paintingCenterYAnim2 = paintingPos.y;
                
                // Calculer la position Y optimale pour maintenir l'angle de 30°
                const distanceFromCenterAnim2 = (ceilingHeightAnim - paintingCenterYAnim2) * Math.tan(optimalAngleAnim2);
                const optimalSpotY = Math.min(ceilingHeightAnim - 0.1, paintingCenterYAnim2 + distanceFromCenterAnim2 / Math.tan(optimalAngleAnim2));
                
                spot.position.x = paintingPos.x + offsetX;
                // Position Y : mouvements verticaux plus prononcés pour la grande salle
                const verticalMovement = Math.sin(animationTime * 0.6 + phase) * 0.3 + 
                                        Math.cos(animationTime * 0.9 + spotPhase) * 0.15;
                spot.position.y = optimalSpotY + verticalMovement;
                spot.position.z = paintingPos.z + offsetZ;
                
                // Cibler le centre du tableau avec légère variation pour effet dynamique
                const targetVariation = 0.1; // Légère variation du point de visée
                spot.target.position.x = paintingPos.x + Math.sin(animationTime * 0.4 + phase) * targetVariation;
                spot.target.position.y = paintingCenterYAnim2 + Math.cos(animationTime * 0.5 + phase) * targetVariation * 0.5;
                spot.target.position.z = paintingPos.z + Math.cos(animationTime * 0.4 + phase) * targetVariation;
                
                // Variation d'intensité plus dynamique (pulsation et vagues)
                // Utiliser la valeur du slider pour respecter le contrôle utilisateur
                const slider = document.getElementById('spot-intensity-slider');
                const sliderIntensity = slider ? parseFloat(slider.value) : config.spots.defaultIntensity || 0.3;
                
                const intensityVariation = 0.3; // Variation plus importante
                const intensityPhase = animationTime * 1.5 + phase;
                const waveIntensity = Math.sin(animationTime * 0.8 + paintingIndex * 0.5) * 0.15; // Effet de vague
                const baseIntensity = sliderIntensity;
                const intensity = baseIntensity + 
                                 Math.sin(intensityPhase) * intensityVariation + 
                                 waveIntensity;
                // Intensité plus puissante : multiplier par 2.5 au lieu de 1.2
                spot.intensity = Math.max(0.2, Math.min(5.0, intensity)) * 2.5;
                
                // Variation de couleur dynamique (spectacle coloré adapté à la grande salle)
                const colorSpeed = 0.25 + (paintingIndex % 3) * 0.1; // Vitesses variées
                const colorPhase = phase * 2.5 + spotPhase;
                const hueVariation = (animationTime * colorSpeed + colorPhase) % 1;
                
                // Base : blanc chaud (4000K), puis variation vers différentes couleurs
                const baseColor = new THREE.Color(config.spots.colorTemperature);
                const baseHSL = baseColor.getHSL({});
                
                // Variation de teinte plus prononcée avec transitions fluides
                const baseHueOffset = (paintingIndex / loadedPaintings.length) * 0.5;
                const hueWave = Math.sin(animationTime * 0.3 + paintingIndex * 0.4) * 0.15; // Onde de couleur
                const hue = (baseHSL.h + baseHueOffset + hueVariation * 0.5 + hueWave) % 1;
                
                // Variation de saturation plus dynamique
                const saturationBase = 0.4 + (paintingIndex % 2) * 0.2; // Saturation de base variée
                const saturationVariation = Math.sin(animationTime * 0.5 + phase) * 0.25 + 
                                          Math.cos(animationTime * 0.7 + spotPhase) * 0.15;
                const saturation = Math.max(0.15, Math.min(0.9, saturationBase + saturationVariation));
                
                // Variation de luminosité avec pulsations
                const lightnessBase = 0.7;
                const lightnessVariation = Math.sin(animationTime * 0.8 + phase) * 0.2 + 
                                          Math.cos(animationTime * 1.1 + spotPhase) * 0.1;
                const lightness = Math.max(0.4, Math.min(1.0, lightnessBase + lightnessVariation));
                
                // Appliquer la couleur avec variations
                spot.color.setHSL(hue, saturation, lightness);
                
                // Mettre à jour le helper
                if (spotHelpers[index]) {
                    scene.remove(spotHelpers[index]);
                    spotHelpers[index] = createLightHelper(spot);
                    if (showHelpers) {
                        scene.add(spotHelpers[index]);
                    }
                }
                
                // Mettre à jour la position et la couleur du spot visuel
                if (spotMeshes[index]) {
                    spotMeshes[index].position.copy(spot.position);
                    // Mettre à jour la couleur de la source lumineuse
                    spotMeshes[index].traverse((child) => {
                        if (child.isMesh && child.material) {
                            if (child.material.emissive) {
                                child.material.emissive.copy(spot.color);
                                child.material.color.copy(spot.color);
                            }
                        }
                    });
                }
            });
        }
    }
    
    renderer.render(scene, camera);
}

// Initialiser quand le DOM est prêt
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

