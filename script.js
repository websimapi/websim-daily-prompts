document.addEventListener('DOMContentLoaded', function() {
  const room = new WebsimSocket();
  const promptInput = document.getElementById('prompt-input');
  const sendButton = document.getElementById('send-button');
  const loader = document.getElementById('loader');
  const debugPanel = document.getElementById('debug-panel');
  const toggleDebug = document.getElementById('toggle-debug');
  const debugAiResponse = document.getElementById('debug-ai-response');
  const debugError = document.getElementById('debug-error');
  const testAiButton = document.getElementById('test-ai');
  const clearPromptsButton = document.getElementById('clear-prompts');
  const refreshButton = document.getElementById('refresh-button');

  // Reduced rate limit to 10 seconds
  const RATE_LIMIT_MS = 60000;
  const MAX_CODE_LENGTH = 3000;
  const PERFORMANCE_THRESHOLD = 60;

  let lastSubmissionTime = 0;
  let lastFrameTime = performance.now();
  let frameCount = 0;
  let currentFps = 0;

  const isAdmin = room.party.client.username === '@project';

  toggleDebug.style.display = isAdmin ? 'block' : 'none';
  debugPanel.style.display = isAdmin ? 'block' : 'none';

  function checkPerformance() {
    frameCount++;
    const currentTime = performance.now();
    const elapsed = currentTime - lastFrameTime;

    if (elapsed >= 1000) {
      currentFps = Math.round((frameCount * 1000) / elapsed);
      frameCount = 0;
      lastFrameTime = currentTime;

      if (isAdmin) {
        debugError.textContent = `FPS: ${currentFps}`;
      }

      if (currentFps < PERFORMANCE_THRESHOLD) {
        console.warn('Performance warning: Low FPS detected');
        if (isAdmin) {
          debugError.textContent = `Performance warning: ${currentFps} FPS`;
        }
      }
    }
    requestAnimationFrame(checkPerformance);
  }
  requestAnimationFrame(checkPerformance);

  function logError(error, context = '') {
    console.error(`Error ${context}:`, error);
    if (isAdmin) {
      debugError.textContent = `${context}: ${error.message}\n${new Date().toISOString()}`;
    }
  }

  async function refreshContent() {
    const contentContainer = document.getElementById('generated-content');
    contentContainer.innerHTML = '';
    fetchAndRenderCodeSnippets();
  }

  async function fetchAndRenderCodeSnippets() {
    try {
      const contentContainer = document.getElementById('generated-content');
      contentContainer.innerHTML = '';
      const collection = room.collection('code_snippets');
      let codeSnippets = collection.getList();

      codeSnippets.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

      codeSnippets.forEach(snippet => {
        renderCodeSnippet(snippet);
      });
    } catch (error) {
      logError(error, 'Fetch and Render Code Snippets');
    }
  }

  async function initialize() {
    try {
      fetchAndRenderCodeSnippets();

      room.collection('code_snippets').subscribe(updatedSnippets => {
        // Sort and render code snippets whenever there is an update
        updatedSnippets.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
        const contentContainer = document.getElementById('generated-content');
        contentContainer.innerHTML = '';
        updatedSnippets.forEach(snippet => {
          renderCodeSnippet(snippet);
        });

        // Update total items count in the rules modal
        const totalItemsElement = document.getElementById('total-items');
        if (totalItemsElement) {
          totalItemsElement.textContent = updatedSnippets.length;
        }
      });

    } catch (error) {
      logError(error, 'Initialization');
    }
  }

  async function moderateContent(text) {
    try {
      debugAiResponse.textContent = "Checking content...";
      const response = await fetch('/api/ai_completion', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          prompt: `Check if the following text contains any illegal content, violent threats, or explicit sexual content.

Respond with a JSON object:

{
  "isAppropriate": boolean,
  "reason": string
}

<example>
{
  "isAppropriate": true,
  "reason": "Content is acceptable."
}
</example>
`,
          data: text
        })
      });

      if (!response.ok) {
        throw new Error(`Moderation request failed: ${response.status}`);
      }

      const resultText = await response.text();
      let result;
      try {
        result = JSON.parse(resultText);
      } catch (e) {
        console.error('Error parsing moderation response as JSON:', resultText);
        throw new Error('Invalid moderation response format');
      }

      debugAiResponse.textContent = `Moderation Result:\n${JSON.stringify(result, null, 2)}`;

      return result;
    } catch (error) {
      logError(error, 'Content Moderation');
      // Assume content is appropriate if moderation fails
      return {
        isAppropriate: true,
        reason: "Content moderation failed, assuming appropriate."
      };
    }
  }

  function containsDisallowedContent(code) {
    const disallowedPatterns = [
      /<iframe/i, 
      /alert\(/i,
      /prompt\(/i,
      /confirm\(/i,
      /eval\(/i,
      /Function\s*\(/i,
      /localStorage\./i,
      /document\.cookie/i,
      /window\.location\.href/i,
      /document\.documentElement\.requestFullscreen/i,
      /position:\s*fixed.*width:\s*100%/i,
      /position:\s*fixed.*height:\s*100%/i,
      /width:\s*100vw/i,
      /height:\s*100vh/i,
    ];

    for (const pattern of disallowedPatterns) {
      if (pattern.test(code)) {
        return true;
      }
    }
    return false;
  }

  async function generateCode(promptText, retryCount = 0) {
    try {
      debugAiResponse.textContent = "Generating code...";

      if (!promptText || promptText.length < 3) {
        showErrorMessage('Please enter a longer prompt');
        return null;
      }

      const collection = room.collection('code_snippets');
      let codeSnippets = collection.getList();

      codeSnippets.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

      const codeSnippetsText = codeSnippets.map(snippet => 
        `ID: ${snippet.id}\nPrompt: ${snippet.prompt}\nCode:\n${snippet.code}`
      ).slice(-5).join('\n\n'); // Only include last 5 snippets for context

      const aiPrompt = `You are a helpful assistant that generates JavaScript/HTML/CSS code based on the user's request.

Context:
- There are currently ${codeSnippets.length} code snippets on the page.
- You have access to the last 5 code snippets for context.
- Focus on generating small, focused changes rather than whole-page modifications.

Current Code Snippets:
${codeSnippetsText}

Rules:
1. No fullscreen/whole-page modifications
2. No iframes at all
3. Keep code simple and focused
4. No alert/prompt/confirm dialogs
5. No eval or Function constructors
6. No localStorage or cookies access
7. Generate valid, executable JavaScript only

<typescript-interface>
interface Response {
  code: string;          // The generated code
  codeId: string|null;   // ID of code to modify, or null for new code
  isValid: boolean;      // Whether code meets requirements
  explanation: string;   // What the code does
}
</typescript-interface>
<example>
{
  "code": "console.log('Hello, world!');",
  "codeId": null,
  "isValid": true,
  "explanation": "Logs 'Hello, world!' to the console."
}
</example>
`;

      const response = await fetch('/api/ai_completion', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          prompt: aiPrompt,
          data: promptText,
          temperature: 0.7, // Add some creativity while maintaining reliability
          max_tokens: 1000  // Ensure enough tokens for complete response
        })
      });

      const responseText = await response.text();

      if (!response.ok) {
        throw new Error(`AI service error: ${response.status} ${response.statusText} - ${responseText}`);
      }

      let result;
      try {
        result = JSON.parse(responseText);
      } catch (e) {
        throw new Error(`Invalid response format: ${e.message} - Response Text: ${responseText}`);
      }

      // Validate response structure and content
      if (!result || typeof result !== 'object' || !result.code || typeof result.isValid !== 'boolean') {
        throw new Error('Invalid AI response structure');
      }

      // Additional validation
      if (
        result.code.length > MAX_CODE_LENGTH ||
        containsDisallowedContent(result.code)
      ) {
        throw new Error('Generated code contains disallowed content');
      }

      // Test code execution
      try {
        new Function(result.code);
      } catch (e) {
        throw new Error('Invalid JavaScript syntax');
      }

      return result;
    } catch (error) {
      if (retryCount < 3) {
        console.log(`Retrying generation (${retryCount + 1})...`);
        await new Promise(resolve => setTimeout(resolve, 1000));
        return generateCode(promptText, retryCount + 1);
      }
      showErrorMessage(`Code generation failed: ${error.message}`);
      return null;
    }
  }

  let cooldownIntervalId = null;

  function startCooldown() {
    if (cooldownIntervalId) {
      clearInterval(cooldownIntervalId);
    }

    let remainingTime = Math.ceil(RATE_LIMIT_MS / 1000);
    sendButton.disabled = true;
    updateSendButtonText(remainingTime);

    const startTime = Date.now();
    
    cooldownIntervalId = setInterval(() => {
      const elapsed = Date.now() - startTime;
      remainingTime = Math.ceil((RATE_LIMIT_MS - elapsed) / 1000);
      
      if (remainingTime <= 0) {
        clearInterval(cooldownIntervalId);
        cooldownIntervalId = null;
        sendButton.disabled = false;
        sendButton.querySelector('span').textContent = 'Send';
        sendButton.classList.remove('loading');
      } else {
        updateSendButtonText(remainingTime);
      }
    }, 100); // Update more frequently for smoother countdown
  }

  function updateSendButtonText(remainingTime) {
    sendButton.querySelector('span').textContent = `Wait ${remainingTime}s`;
  }

  async function submitReport(reportText, codeId) {
    try {
      // Check cooldown using localStorage
      const lastReportTime = localStorage.getItem('lastReportTime');
      const now = Date.now();
      const REPORT_COOLDOWN = 30 * 60 * 1000; // 30 minutes

      if (lastReportTime && (now - parseInt(lastReportTime)) < REPORT_COOLDOWN) {
        const remainingMinutes = Math.ceil((REPORT_COOLDOWN - (now - parseInt(lastReportTime))) / 60000);
        showErrorMessage(`Please wait ${remainingMinutes} minutes before submitting another report`);
        return false;
      }

      // Discord webhook configuration
      const webhookUrl = 'https://discord.com/api/webhooks/1331685308315467888/gM5A_ryP11RuFjHTBhcKKEzJMsRYONbJ5hbKEt7aTlxg9LWuRdqss10-DKSPGHlhW_a1';
      
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          content: `**New Report**\nReporter: ${room.party.client.username}\nCode ID: ${codeId}\nTimestamp: ${new Date().toISOString()}\nReport: ${reportText}`
        })
      });

      if (!response.ok) {
        throw new Error('Failed to submit report to Discord');
      }

      // Update localStorage with current timestamp
      localStorage.setItem('lastReportTime', now.toString());
      return true;
    } catch (error) {
      console.error('Error submitting report:', error);
      return false;
    }
  }

  function showReportDialog(codeId) {
    const dialog = document.getElementById('report-dialog');
    const textarea = dialog.querySelector('textarea');
    const submitBtn = dialog.querySelector('.submit');
    const cancelBtn = dialog.querySelector('.cancel');
    const successMsg = dialog.querySelector('.report-success');

    dialog.style.display = 'block';
    textarea.value = '';
    successMsg.style.display = 'none';

    submitBtn.onclick = async () => {
      if (textarea.value.trim().length < 10) {
        showErrorMessage('Please provide more details in your report');
        return;
      }

      submitBtn.disabled = true;
      const success = await submitReport(textarea.value, codeId);
      submitBtn.disabled = false;

      if (success) {
        successMsg.style.display = 'block';
        setTimeout(() => {
          dialog.style.display = 'none';
        }, 2000);
      } else {
        showErrorMessage('Failed to submit report. Please try again.');
      }
    };

    cancelBtn.onclick = () => {
      dialog.style.display = 'none';
    };
  }

  function renderCodeSnippet(codeSnippet) {
    try {
      // Create container for code
      const container = document.createElement('div');
      container.style.position = 'relative';
      container.dataset.snippetId = codeSnippet.id;

      // Add report button
      const reportBtn = document.createElement('button');
      reportBtn.className = 'report-button';
      reportBtn.innerHTML = `
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M15.73 3H8.27L3 8.27v7.46L8.27 21h7.46L21 15.73V8.27L15.73 3zM12 17.3c-.72 0-1.3-.58-1.3-1.3 0-.72.58-1.3 1.3-1.3.72 0 1.3.58 1.3 1.3 0 .72-.58 1.3-1.3 1.3zm1-4.3h-2V7h2v6z" fill="currentColor"/>
        </svg>
      `;
      reportBtn.title = 'Report inappropriate content';
      reportBtn.onclick = () => showReportDialog(codeSnippet.id);
      container.appendChild(reportBtn);

      document.getElementById('generated-content').appendChild(container);

      // Execute the code snippet
      new Function(codeSnippet.code)();
    } catch (error) {
      console.error('Error executing code:', error);
      if (isAdmin) {
        debugError.textContent = `Render Error: ${error.message}`;
      }
    }
  }

  function showErrorMessage(message) {
    const errorDisplay = document.getElementById('error-display');
    if (errorDisplay) {
      errorDisplay.textContent = message;
      errorDisplay.style.display = 'block';
      setTimeout(() => {
        errorDisplay.style.display = 'none';
      }, 5000);
    } else {
      alert(message);
    }
  }

  const rulesModal = document.getElementById('rules-modal');
  const rulesButton = document.getElementById('rules-button');
  const closeButton = document.querySelector('.close-button');

  rulesButton.addEventListener('click', () => {
    rulesModal.style.display = "block";
  });

  closeButton.addEventListener('click', () => {
    rulesModal.style.display = "none";
  });

  window.addEventListener('click', (event) => {
    if (event.target === rulesModal) {
      rulesModal.style.display = "none";
    }
  });

  testAiButton.addEventListener('click', async () => {
    try {
      const testPrompt = "Generate a small code snippet that changes the background color to blue";
      debugAiResponse.textContent = "Testing AI...";
      const result = await generateCode(testPrompt);
      debugAiResponse.textContent = `Test Result:\nPrompt: ${testPrompt}\nResponse:\n${JSON.stringify(result, null, 2)}`;
    } catch (error) {
      logError(error, 'AI Test');
    }
  });

  clearPromptsButton.addEventListener('click', async () => {
    try {
      const codeSnippets = room.collection('code_snippets').getList();
      for (const snippet of codeSnippets) {
        await room.collection('code_snippets').delete(snippet.id);
      }
      debugAiResponse.textContent = "Cleared all code snippets";
      const contentContainer = document.getElementById('generated-content');
      contentContainer.innerHTML = '';
    } catch (error) {
      logError(error, 'Clear Code Snippets');
    }
  });

  toggleDebug.addEventListener('click', () => {
    debugPanel.classList.toggle('active');
  });

  refreshButton.addEventListener('click', refreshContent);

  sendButton.addEventListener('click', handleSend);
  promptInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      handleSend();
    }
  });

  async function handleSend() {
    const now = Date.now();
    if (now - lastSubmissionTime < RATE_LIMIT_MS) {
      showErrorMessage(`Please wait ${Math.ceil((RATE_LIMIT_MS - (now - lastSubmissionTime)) / 1000)} seconds...`);
      return;
    }

    const promptValue = promptInput.value.trim();
    if (!promptValue) return;

    const originalPrompt = promptValue;
    sendButton.disabled = true;
    sendButton.classList.add('loading');
    sendButton.querySelector('span').textContent = 'Working...';

    try {
      const moderationResult = await moderateContent(promptValue);
      if (!moderationResult.isAppropriate) {
        showErrorMessage('Your message was flagged as inappropriate. Please try again.');
        return;
      }

      const generatedResult = await generateCode(promptValue);
      if (!generatedResult || !generatedResult.code) {
        return; // Error message already displayed
      }

      const codeId = generatedResult.codeId || null;
      const generatedCode = generatedResult.code;

      const collection = room.collection('code_snippets');

      if (codeId) {
        // Update existing code snippet
        const existingSnippet = collection.getList().find(snippet => snippet.id === codeId);
        if (existingSnippet) {
          await collection.update(existingSnippet.id, {
            code: generatedCode,
            prompt: originalPrompt,
            timestamp: new Date().toISOString(),
          });
        } else {
          await collection.create({
            code: generatedCode,
            prompt: originalPrompt,
            timestamp: new Date().toISOString(),
            username: room.party.client.username
          });
        }
      } else {
        await collection.create({
          code: generatedCode,
          prompt: originalPrompt,
          timestamp: new Date().toISOString(),
          username: room.party.client.username
        });
      }

      promptInput.value = '';
      lastSubmissionTime = now;
      startCooldown();
    } catch (error) {
      console.error('Error:', error);
      showErrorMessage('An error occurred. Please try again in a moment.');
      logError(error, 'Handle Send');
    } finally {
      sendButton.disabled = false;
      sendButton.classList.remove('loading');
      sendButton.querySelector('span').textContent = 'Send';
    }
  }

  let autoRefreshInterval = setInterval(refreshContent, 5000);

  function resetAutoRefresh() {
    clearInterval(autoRefreshInterval);
    autoRefreshInterval = setInterval(refreshContent, 5000);
  }

  document.addEventListener('click', resetAutoRefresh);
  document.addEventListener('keypress', resetAutoRefresh);
  document.addEventListener('scroll', resetAutoRefresh);

  window.addEventListener('beforeunload', () => {
    clearInterval(cooldownIntervalId);
    clearInterval(autoRefreshInterval);
  });

  async function fetchAndDisplayEmojis() {
    try {
      const response = await fetch('https://api.github.com/emojis');
      const data = await response.json();

      const emojisContainer = document.createElement('div');
      emojisContainer.style.display = 'flex';
      emojisContainer.style.flexWrap = 'wrap';
      emojisContainer.style.justifyContent = 'center';
      emojisContainer.style.padding = '20px';

      for (const [name, url] of Object.entries(data)) {
        const emojiImg = document.createElement('img');
        emojiImg.src = url;
        emojiImg.alt = name;
        emojiImg.title = name;
        emojiImg.style.width = '32px';
        emojiImg.style.height = '32px';
        emojiImg.style.margin = '2px';
        emojisContainer.appendChild(emojiImg);
      }

      document.body.appendChild(emojisContainer);
    } catch(error) {
      console.error('Error fetching emojis:', error);
      if (isAdmin) {
        debugError.textContent = `Fetch Emojis Error: ${error.message}`;
      }
    }
  }

  fetchAndDisplayEmojis();

  initialize();
});