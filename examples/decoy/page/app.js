const go = (plan) => { location.href = "/signup" + (plan ? "?plan=" + plan : ""); };
document.querySelector("#cta").addEventListener("click", () => go());

const slides = [...document.querySelectorAll(".slides p")];
let at = 0;
document.querySelector(".next").addEventListener("click", () => {
  slides[at].hidden = true;
  at = (at + 1) % slides.length;
  slides[at].hidden = false;
});

document.querySelectorAll(".plan").forEach((b) =>
  b.addEventListener("click", async () => {
    try {
      const r = await fetch("/api/seats?plan=" + b.dataset.plan);
      const { open } = await r.json();
      if (open) go(b.dataset.plan);
    } catch (e) {
      console.warn(e);
    }
  })
);
