export type ImageCropRect = {
    x: number;
    y: number;
    width: number;
    height: number;
};

export type CropHandle = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";
type ImageSize = { width: number; height: number };

export const cropAspectPresets = [
    { label: "1:1", width: 1, height: 1 },
    { label: "4:3", width: 4, height: 3 },
    { label: "3:4", width: 3, height: 4 },
    { label: "3:2", width: 3, height: 2 },
    { label: "2:3", width: 2, height: 3 },
    { label: "16:9", width: 16, height: 9 },
    { label: "9:16", width: 9, height: 16 },
    { label: "21:9", width: 21, height: 9 },
];

const minCrop = 0.06;

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

export function fitCropAspect(crop: ImageCropRect, ratio: number): ImageCropRect {
    // Preserve the crop's area when it fits, so switching ratios repeatedly
    // doesn't progressively shrink the selected region.
    const width = Math.min(1, ratio, Math.sqrt(crop.width * crop.height * ratio));
    const height = width / ratio;
    return {
        x: clamp(crop.x + (crop.width - width) / 2, 0, 1 - width),
        y: clamp(crop.y + (crop.height - height) / 2, 0, 1 - height),
        width,
        height,
    };
}

export function moveImageCrop(crop: ImageCropRect, dx: number, dy: number): ImageCropRect {
    return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.width), y: clamp(crop.y + dy, 0, 1 - crop.height) };
}

export function resizeImageCrop(crop: ImageCropRect, dx: number, dy: number, handle: CropHandle, ratio?: number): ImageCropRect {
    const horizontal = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
    const vertical = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
    const anchorX = crop.x + crop.width * (1 - horizontal) / 2;
    const anchorY = crop.y + crop.height * (1 - vertical) / 2;
    const maxWidth = horizontal === 1 ? 1 - anchorX : horizontal === -1 ? anchorX : 2 * Math.min(anchorX, 1 - anchorX);
    const maxHeight = vertical === 1 ? 1 - anchorY : vertical === -1 ? anchorY : 2 * Math.min(anchorY, 1 - anchorY);
    const requestedWidth = crop.width + horizontal * dx;
    const requestedHeight = crop.height + vertical * dy;
    let width, height;
    if (ratio) {
        const max = Math.min(maxWidth, maxHeight * ratio);
        const resizeByHeight = !horizontal || (vertical !== 0 && Math.abs(dy / crop.height) > Math.abs(dx / crop.width));
        width = clamp(resizeByHeight ? requestedHeight * ratio : requestedWidth, Math.min(minCrop, minCrop * ratio, max), max);
        height = width / ratio;
    } else {
        width = horizontal ? clamp(requestedWidth, Math.min(minCrop, maxWidth), maxWidth) : crop.width;
        height = vertical ? clamp(requestedHeight, Math.min(minCrop, maxHeight), maxHeight) : crop.height;
    }
    return { x: anchorX - width * (1 - horizontal) / 2, y: anchorY - height * (1 - vertical) / 2, width, height };
}

export function imageCropPixels(crop: ImageCropRect, image: ImageSize, preset?: ImageSize): ImageCropRect {
    const idealWidth = crop.width * image.width;
    const idealHeight = crop.height * image.height;
    let width = clamp(Math.round(idealWidth), 1, image.width);
    let height = clamp(Math.round(idealHeight), 1, image.height);
    if (preset && image.width >= preset.width && image.height >= preset.height) {
        const units = Math.max(1, Math.floor(Math.min(idealWidth / preset.width, idealHeight / preset.height) + 1e-8));
        width = units * preset.width;
        height = units * preset.height;
    }
    return {
        x: clamp(Math.round(crop.x * image.width + (idealWidth - width) / 2), 0, image.width - width),
        y: clamp(Math.round(crop.y * image.height + (idealHeight - height) / 2), 0, image.height - height),
        width,
        height,
    };
}
