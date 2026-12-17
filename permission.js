const btn = document.getElementById('grant');
const status = document.getElementById('status');
const next = document.getElementById('next');

function done() {
  status.textContent = 'Microphone access granted.';
  status.className = 'status ok';
  btn.hidden = true;
  next.hidden = false;
}

async function request() {
  btn.disabled = true;
  status.textContent = 'Waiting for your answer in the prompt above…';
  status.className = 'status';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    done();
  } catch (err) {
    btn.disabled = false;
    status.className = 'status err';
    status.textContent = err.name === 'NotAllowedError'
      ? 'Access was blocked. Click the icon at the left of the address bar, allow the microphone, then try again.'
      : err.name === 'NotFoundError'
        ? 'No microphone was found. Plug one in and try again.'
        : `Couldn't get the microphone: ${err.message}`;
  }
}

btn.addEventListener('click', request);

navigator.permissions.query({ name: 'microphone' }).then((p) => {
  if (p.state === 'granted') done();
  else request();
}).catch(request);
