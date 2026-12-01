// Retner SmartPush — Tailwind theme extension (merge into your tailwind.config)
module.exports = {
  theme: {
    extend: {
      colors: {
        "base": "#FAFAF7",
        "surface": "#FFFFFF",
        "sunk": "#F3F2EC",
        "line": "#ECEBE5",
        "line2": "#DFDED7",
        "ink": {
                "DEFAULT": "#202923",
                "2": "#565E58",
                "3": "#8B928D",
                "4": "#B9BEBA"
        },
        "khus": {
                "tint": "#E3F5EA",
                "DEFAULT": "#25B865",
                "deep": "#0E7C45"
        },
        "peach": {
                "tint": "#FFE7E2",
                "DEFAULT": "#FF8A7A",
                "deep": "#E8335E"
        },
        "mango": {
                "tint": "#FFF1CC",
                "DEFAULT": "#FFB21E",
                "deep": "#F25C0C"
        }
},
      backgroundImage: {
        coral: 'linear-gradient(135deg,#FF9A8B 0%,#F4637A 100%)',
        mango: 'linear-gradient(160deg,#FFF6DB 0%,#FFE7A6 55%,#FFD36A 100%)',
        blush: 'linear-gradient(165deg,#FFF7F4 0%,#FFE7E2 75%,#FFD5CC 100%)',
        mint: 'linear-gradient(165deg,#F6FCF8 0%,#E3F5EA 70%,#D2EFDD 100%)',
        retention: 'linear-gradient(165deg,#DDF5E7 0%,#BDE9CE 100%)',
      },
      fontFamily: { serif: ['Newsreader','Georgia','serif'], sans: ['Geist','system-ui','sans-serif'] },
      borderRadius: { card: '24px', hero: '28px', input: '14px', tile: '13px' },
    },
  },
};
