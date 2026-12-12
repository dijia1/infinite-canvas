// Self-contained demo pictures. Switching the scene never starts a generation job.
export function landscape(night: boolean) {
    const sky = night ? ["#101845", "#676ac7", "#fc999a"] : ["#4969ac", "#fa8a64", "#ffe593"];
    const sun = night ? "#fff1da" : "#fff7c1";
    const trees = [2, 13, 24, 27, 33, 41, 56, 69, 75, 82, 94, 109, 127, 144, 461, 482, 493, 518, 526, 544, 552, 567, 573, 588, 603, 616, 628, 637];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 640 360">
        <defs>
            <linearGradient id="sky" x2="0" y2="1">
                <stop stop-color="${sky[0]}"/><stop offset=".62" stop-color="${sky[1]}"/><stop offset="1" stop-color="${sky[2]}"/>
            </linearGradient>
            <linearGradient id="water" x2="0" y2="1">
                <stop stop-color="${sky[2]}"/><stop offset=".32" stop-color="${sky[1]}"/><stop offset="1" stop-color="#395488"/>
            </linearGradient>
            <radialGradient id="light"><stop stop-color="${sun}"/><stop offset="1" stop-color="${sky[1]}" stop-opacity="0"/></radialGradient>
            <path id="fir" d="M0 0l-4 22 2-1-5 15 4-2-6 18 5-2-7 17 5-2-8 21 12-4v17h4V82l11 4-7-20 5 1-7-18 5 3-6-18 4 2-5-15 2 1Z"/>
        </defs>
        <path fill="url(#sky)" d="M0 0h640v220H0z"/>
        <circle cx="378" cy="135" r="143" fill="url(#light)"/>
        <circle cx="378" cy="135" r="42" fill="${sun}"/>
        <path fill="#fff3df" opacity=".32" d="M0 67h104l18 5 60 2H0zM640 95H520l-18 5-72 4h210zM166 104h89l26 5H122zM359 122h73l33 3h-76z"/>
        <path fill="#c76b72" d="M0 122l146 41 99-41 54 41 23-10 48 22 75-40 65 12 130-58v121H0z"/>
        <path fill="#79547a" d="M0 74l54 30 32 32 56-20 42 26 18-7 62 41 59-6 67 20 59-30 55-26 43-48 37 40 56 10v90H0z"/>
        <path fill="#454675" d="M0 88l95 50 34 26 33-6 65 30 81 16 131-24 52-19 41-8 108-74v139H0z"/>
        <path fill="#283762" d="M0 136l96 41 50 8 108 28 185-8 79-37 38-1 84-33v84H0z"/>
        <path fill="url(#water)" d="M0 214h640v146H0z"/>
        <path fill="#30375d" opacity=".56" d="M0 214h295l-94 16 33 5-105 14 20 19L0 304zM640 214H413l60 11-34 6 83 9 118 42z"/>
        ${Array.from({ length: 24 }, (_, i) => `<path stroke="${sun}" stroke-width="${1 + (i % 3)}" opacity="${0.85 - i * 0.025}" d="M${353 + Math.sin(i * 13) * 20} ${217 + i * 4.8}h${32 + ((i * 21) % 58)}"/>`).join("")}
        <path fill="#192740" d="M0 173l79 27 59 4 67 12-85 4 31 8-151 12zM640 151l-79 36-50 6-76 23 116 5-25 8 114 1z"/>
        <path fill="#101d34" d="M0 218l66 30 62 7-20 8 45 17 36 2 22 9 87 15-15 8 89 27 64-37 78-18 126-58v132H0z"/>
        <g fill="#101d34">${trees
            .map((x, i) => {
                const scale = 0.25 + Math.pow(Math.abs(x - 320) / 320, 4) * (1 + ((i * 13) % 7) / 5);
                return `<use href="#fir" transform="translate(${x} ${308 - Math.abs(x - 320) * 0.12 - scale * 90}) scale(${scale})"/>`;
            })
            .join("")}</g>
        <path fill="none" stroke="#342c46" stroke-width="2" d="M195 70q8-2 13 5 1-7 12-8m14-13q5-1 8 3 2-4 7-5m-88 26q5 0 9 4 1-5 7-5"/>
    </svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
