package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.example.firebase.configureAppCheck
import com.example.theme.HandsMobileTheme
import com.example.ui.HandsMobileApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Configure Firebase App Check BEFORE setContent, ViewModels, or any Firebase calls
        configureAppCheck(this, intent)
        enableEdgeToEdge()
        setContent {
            HandsMobileTheme {
                HandsMobileApp()
            }
        }
    }
}
